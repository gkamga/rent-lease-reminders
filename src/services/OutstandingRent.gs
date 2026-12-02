/**
 * Landlord-entered outstanding-rent snapshot (Simplified MVP 1.2).
 *
 * The owner/landlord (acting as accountant) records the latest
 * outstanding rent, excluding late fees, for a tenant and rent month. The
 * snapshot is the sole amount source for the overdue reminder and the
 * "total outstanding rent" / "late tenants" dashboard metrics; it is NOT a
 * ledger charge and never posts a fee.
 *
 * A correction replaces the previous snapshot for the same tenant + period
 * (latest wins). Amounts are non-negative integer cents; $0 records paid-in-full.
 */

var OUTSTANDING_STATUS_MISSING_ = 'MISSING';
var OUTSTANDING_STATUS_CURRENT_ = 'CURRENT';
var OUTSTANDING_STATUS_STALE_ = 'STALE';
var OUTSTANDING_STATUS_PAID_ = 'PAID';
var OUTSTANDING_STATUS_INVALID_ = 'INVALID';

// ---------------------------------------------------------------------------
// Pure helpers (no Apps Script globals)
// ---------------------------------------------------------------------------

/**
 * Parse a stored snapshot amount to a non-negative integer number of cents.
 * Returns null for blank, fractional, negative, comma-formatted or otherwise
 * non-integer values so a corrupt cell is never mistaken for $0 or truncated.
 */
function parseOutstandingAmountCents_(value) {
  if (typeof value === 'number') {
    if (!isFinite(value) || Math.floor(value) !== value || value < 0) {return null;}
    return value;
  }
  var text = String(value === undefined || value === null ? '' : value).trim();
  if (!/^\d+$/.test(text)) {return null;}
  var cents = parseInt(text, 10);
  return isFinite(cents) && cents >= 0 ? cents : null;
}

/** True when `candidate` is the more recent snapshot than `current`. */
function outstandingRowIsNewer_(candidate, current) {
  var candidateMs = Date.parse(String((candidate && candidate.updated_at) || ''));
  var currentMs = Date.parse(String((current && current.updated_at) || ''));
  candidateMs = isNaN(candidateMs) ? -Infinity : candidateMs;
  currentMs = isNaN(currentMs) ? -Infinity : currentMs;
  if (candidateMs !== currentMs) {return candidateMs > currentMs;}
  var candidateText = String((candidate && candidate.updated_at) || '');
  var currentText = String((current && current.updated_at) || '');
  if (candidateText !== currentText) {return candidateText > currentText;}
  return String((candidate && candidate.outstanding_id) || '') >
    String((current && current.outstanding_id) || '');
}

/**
 * Latest outstanding-rent snapshot per tenant for one period. When more than
 * one row exists for the same tenant + period, the one with the greatest
 * `updated_at` instant wins (parsed, not string-compared); the older row is
 * ignored (not summed).
 */
function latestOutstandingRentByTenant_(rows, period) {
  var map = {};
  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i];
    if (!row || row.rent_period !== period) {continue;}
    var tid = String(row.tenant_id || '');
    if (!tid) {continue;}
    var existing = map[tid];
    if (!existing || outstandingRowIsNewer_(row, existing)) {
      map[tid] = row;
    }
  }
  return map;
}

/**
 * Assess one tenant-period snapshot for the overdue workflow.
 *
 *  - Missing row:        MISSING  (flag for review, never guess a balance)
 *  - Unparseable amount: INVALID  (flag for review, never treat as $0)
 *  - Amount <= 0:        PAID     (no overdue reminder)
 *  - Fresh positive:     CURRENT  (eligible)
 *  - Positive but stale: STALE    (as-of date outside the period or in the
 *                                  future relative to the run date)
 */
function outstandingSnapshotAssessment_(row, period, runDate) {
  if (!row) {return { status: OUTSTANDING_STATUS_MISSING_, amount_cents: 0, as_of_date: '' };}
  var amount = parseOutstandingAmountCents_(row.amount_cents);
  if (amount === null) {
    return {
      status: OUTSTANDING_STATUS_INVALID_, amount_cents: 0,
      as_of_date: normalizeDateOnlyValue_(row.as_of_date),
    };
  }
  if (amount <= 0) {
    return { status: OUTSTANDING_STATUS_PAID_, amount_cents: 0, as_of_date: normalizeDateOnlyValue_(row.as_of_date) };
  }
  var asOf = normalizeDateOnlyValue_(row.as_of_date);
  var periodStart = period + '-01';
  if (!asOf || asOf < periodStart || asOf > runDate) {
    return { status: OUTSTANDING_STATUS_STALE_, amount_cents: amount, as_of_date: asOf || '' };
  }
  return { status: OUTSTANDING_STATUS_CURRENT_, amount_cents: amount, as_of_date: asOf };
}

/**
 * The fee amount already recorded for this lease + period, net of posted
 * adjustments. A posted fee is authoritative over a recomputed policy amount so
 * a waiver, partial credit or approved adjustment is never undone. A WAIVED
 * fee charge is authoritative at zero. PROPOSED (unapproved) fees are ignored.
 */
function lateFeeLedgerNet_(lease, charges, period) {
  var result = { found: false, fee_cents: 0, waived: false };
  if (!lease || !lease.lease_id || !period) {return result;}
  var postedFeeCents = 0;
  var creditCents = 0;
  for (var i = 0; i < (charges || []).length; i++) {
    var charge = charges[i];
    if (!charge || String(charge.lease_id || '') !== String(lease.lease_id)) {continue;}
    if (String(charge.rent_period || '') !== String(period)) {continue;}
    var status = String(charge.status || '').toUpperCase();
    if (charge.category === 'LATE_FEE') {
      if (status === 'WAIVED') {result.found = true; result.waived = true;}
      else if (status === 'POSTED') {
        result.found = true;
        postedFeeCents += parseInt(charge.amount_cents, 10) || 0;
      }
    } else if (charge.category === 'ADJUSTMENT' && status === 'POSTED') {
      creditCents += parseInt(charge.amount_cents, 10) || 0;
    }
  }
  // A WAIVED fee is authoritative at zero even if a posted row also exists.
  if (result.waived) {return result;}
  var net = postedFeeCents + creditCents;
  if (net < 0) {net = 0;}
  result.fee_cents = net;
  if (result.found && postedFeeCents > 0 && net === 0) {result.waived = true;}
  return result;
}

/**
 * Applicable approved late fee for a lease, at send time (never posted).
 *
 * Order of authority (INC-10, revised D3):
 *  1. A fee recorded for this lease + period (posted net of adjustments, or a
 *     waiver) always wins over the configured amount, so a legitimately
 *     incurred historical fee is preserved even if the configured amount later
 *     becomes zero.
 *  2. Otherwise the single authoritative per-lease Late Fee Amount
 *     (`late_fee_cents`) applies. Zero means no new fee applies; there is no
 *     legacy-policy fallback.
 * Returns `authorized: false` (rent-only notice) whenever no fee applies.
 */
function overdueFeeForLease_(lease, charges, period) {
  // A fee already recorded for this lease + period is authoritative over the
  // configured amount, even if the lease's configured amount later changed.
  var ledger = lateFeeLedgerNet_(lease, charges || [], period);
  if (ledger.found) {
    return { fee_cents: ledger.fee_cents, authorized: true, waived: ledger.waived, source: 'LEDGER' };
  }
  var configured = leaseLateFeeAmountCents_(lease);
  if (configured === 0) {
    return { fee_cents: 0, authorized: false, source: 'LEASE_LATE_FEE' };
  }
  // INC-10 owner decision: the configured amount is applied automatically only
  // to a conventional lease — a recorded, positive Tenant Rent equal to Total
  // Rent. A partial subsidy, a fully subsidized lease (Tenant Rent zero), or an
  // unrecorded Tenant Rent cannot establish that the tenant's own contribution
  // is unpaid, so the fee requires explicit owner approval. Only a fee recorded
  // for this lease + period (handled above) is otherwise authoritative. This
  // prevents misrepresenting an unpaid government contribution as tenant debt
  // without inventing a payment split.
  var totalCents = parsePositiveCents_(lease && lease.rent_cents);
  var tenantCents = parseNonNegativeCents_(lease && lease.tenant_rent_cents);
  var conventional = totalCents !== null && tenantCents !== null &&
    tenantCents > 0 && tenantCents === totalCents;
  if (!conventional) {
    return {
      fee_cents: 0, authorized: false, requiresAuthorization: true,
      source: 'LEASE_LATE_FEE',
    };
  }
  return { fee_cents: configured, authorized: true, source: 'LEASE_LATE_FEE' };
}

// ---------------------------------------------------------------------------
// Owner-gated service
// ---------------------------------------------------------------------------

/** Latest snapshot per tenant for one period, decorated for the RPC. */
function listOutstandingRentForPeriod_(rows, period) {
  var map = latestOutstandingRentByTenant_(rows, period);
  var result = [];
  for (var tid in map) {
    if (!Object.prototype.hasOwnProperty.call(map, tid)) {continue;}
    result.push(decorateOutstandingRow_(map[tid]));
  }
  result.sort(function (a, b) {
    if (a.tenant_id < b.tenant_id) {return -1;}
    if (a.tenant_id > b.tenant_id) {return 1;}
    return 0;
  });
  return result;
}

function decorateOutstandingRow_(row) {
  var amount = parseOutstandingAmountCents_(row.amount_cents);
  return {
    outstanding_id: row.outstanding_id,
    tenant_id: row.tenant_id,
    lease_id: row.lease_id || '',
    rent_period: row.rent_period,
    amount_cents: amount,
    amount_dollars: amount === null ? '' : formatCents_(amount),
    as_of_date: normalizeDateOnlyValue_(row.as_of_date),
    entered_by: row.entered_by || '',
    updated_at: normalizeTimestampValue_(row.updated_at),
  };
}

/** List latest outstanding-rent snapshots, optionally filtered by period. */
function listOutstandingRent_(filters) {
  requireOwner_();
  filters = filters || {};
  var data = readLedgerSnapshot_();
  var rows = data.OutstandingRent || [];
  var period = filters.period || currentRentPeriod_();
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['period must be YYYY-MM.'], period: period };
  }
  var snapshots = listOutstandingRentForPeriod_(rows, period);
  return {
    success: true,
    period: period,
    count: snapshots.length,
    snapshots: snapshots,
    errors: [],
  };
}

/**
 * Save (create or correct) the landlord-entered outstanding rent for one
 * tenant and rent month. The latest entry replaces the previous snapshot for
 * the same tenant + period. Amount is non-negative integer cents; $0 records
 * paid-in-full. Runs under the script lock and writes an audit entry.
 */
function saveOutstandingRent_(data) {
  requireOwner_();
  if (!data || typeof data !== 'object') {
    throw new Error('Outstanding rent data is required.');
  }

  var tenantId = String(data.tenant_id || '').trim();
  var period = String(data.rent_period || '').trim();
  if (!period) {period = currentRentPeriod_();}

  // Fail-closed input validation before the lock.
  if (!isValidId_('tenant_id', tenantId)) {
    return { success: false, errors: ['tenant_id must be in T-### format.'], outstanding_id: null };
  }
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['rent_period must be YYYY-MM.'], outstanding_id: null };
  }
  var amount = parseNonNegativeCents_(data.amount_cents);
  if (amount === null) {
    return { success: false, errors: ['amount_cents must be a non-negative integer number of cents.'], outstanding_id: null };
  }
  var asOfDate = normalizeDateOnlyValue_(data.as_of_date);
  if (!isValidDate_(asOfDate)) {
    return { success: false, errors: ['as_of_date must be a valid YYYY-MM-DD date.'], outstanding_id: null };
  }
  var leaseId = data.lease_id !== undefined && data.lease_id !== null
    ? String(data.lease_id).trim() : '';

  return withLock_(function () {
    var allData = readLedgerSnapshot_();
    var tenants = allData.Tenants || [];
    var tenant = findTenantRow_(tenants, tenantId);
    if (!tenant) {
      return { success: false, errors: ['Tenant ' + tenantId + ' not found.'], outstanding_id: null };
    }

    var leases = allData.Leases || [];
    if (leaseId) {
      if (!isValidId_('lease_id', leaseId)) {
        return { success: false, errors: ['lease_id must be in L-### format.'], outstanding_id: null };
      }
      var leaseOwner = false;
      for (var l = 0; l < leases.length; l++) {
        if (leases[l].lease_id === leaseId && leases[l].tenant_id === tenantId) {
          leaseOwner = true;
          break;
        }
      }
      if (!leaseOwner) {
        return { success: false, errors: ['Lease ' + leaseId + ' does not belong to tenant ' + tenantId + '.'], outstanding_id: null };
      }
    }

    // Resolve the tenant's current-period lease when none is supplied.
    if (!leaseId) {
      var eligible = eligibleLeasesForPeriod_(leases, tenants, period);
      for (var e = 0; e < eligible.length; e++) {
        if (eligible[e].tenant_id === tenantId) {leaseId = eligible[e].lease_id; break;}
      }
    }

    var rows = allData.OutstandingRent || [];
    var existingIndex = -1;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].tenant_id === tenantId && rows[i].rent_period === period) {
        existingIndex = i;
        break;
      }
    }

    var now = ledgerNowIso_();
    var actor = currentActor_();
    var existing = existingIndex === -1 ? null : rows[existingIndex];
    var before = existing ? JSON.stringify(existing) : null;
    var beforeDigest = existing ? operationRowDigest_('OutstandingRent', existing) : '';

    // An identical re-save writes nothing and creates no audit row (FR-04
    // semantics). This also prevents a retry after an interrupted operation
    // from producing a second modification entry for the same values.
    if (existing &&
        String(existing.amount_cents) === String(amount) &&
        normalizeDateOnlyValue_(existing.as_of_date) === asOfDate &&
        String(existing.lease_id || '') === String(leaseId || '')) {
      return {
        success: true,
        outstanding_id: existing.outstanding_id,
        tenant_id: tenantId,
        rent_period: period,
        amount_cents: amount,
        as_of_date: asOfDate,
        unchanged: true,
        errors: [],
      };
    }

    if (existing) {
      existing.amount_cents = String(amount);
      existing.as_of_date = asOfDate;
      existing.lease_id = leaseId;
      existing.entered_by = actor;
      existing.updated_at = now;
      rows[existingIndex] = existing;
    } else {
      var existingIds = [];
      for (var j = 0; j < rows.length; j++) {existingIds.push(rows[j].outstanding_id);}
      var outstandingId = nextLedgerId_('OST-', 5, existingIds);
      var row = {
        outstanding_id: outstandingId,
        tenant_id: tenantId,
        lease_id: leaseId,
        rent_period: period,
        amount_cents: String(amount),
        as_of_date: asOfDate,
        entered_by: actor,
        updated_at: now,
      };
      rows.push(row);
      existing = row;
    }

    var after = JSON.stringify(existing);
    var auditReason = 'Outstanding rent ' + amount + ' cents as of ' + asOfDate +
      ' for tenant ' + tenantId + ' period ' + period;
    var operation;
    try {
      operation = beginTrackedOperationUnderLock_(
        'OUTSTANDING_RENT_SAVE', 'OUTSTANDING_RENT', existing.outstanding_id, {
          summary: auditReason,
          writes: [{
            tab: 'OutstandingRent', key: 'outstanding_id', id: existing.outstanding_id,
            kind: existingIndex === -1 ? 'create' : 'update',
            before_digest: beforeDigest,
            after_digest: operationRowDigest_('OutstandingRent', existing),
          }],
          audit: [{
            action: 'OUTSTANDING_RENT_SAVED', entity_type: 'OUTSTANDING_RENT',
            entity_id: existing.outstanding_id, reason: auditReason,
            before: before, after: after,
          }],
        }
      );
    } catch (_startError) {
      return {
        success: false, outstanding_id: null, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }

    try {
      applyRowWritesUnderLock_('OutstandingRent', [{
        kind: existingIndex === -1 ? 'create' : 'update',
        key: existing.outstanding_id, row: existing,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'OUTSTANDING_RENT_SAVED', 'OUTSTANDING_RENT', existing.outstanding_id,
        before, after, auditReason, operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        tenant_id: tenantId, rent_period: period,
      });
    }

    return {
      success: true,
      outstanding_id: existing.outstanding_id,
      tenant_id: tenantId,
      rent_period: period,
      amount_cents: amount,
      as_of_date: asOfDate,
      errors: [],
    };
  });
}
