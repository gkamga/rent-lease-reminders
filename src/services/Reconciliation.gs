/**
 * Period-level reconciliation READY gate and tenant/period dispute holds
 * (INC-04). Implements the PRE-05 workflow: after payments are reconciled and
 * fees decided, the landlord marks a month READY. READY is refused while
 * unresolved payments, active dispute holds, or pending fee reviews would make
 * the balances unreliable, and is invalidated on any later financial change.
 */

var HOLD_ACTIVE_TRUE_ = 'True';
var HOLD_ACTIVE_FALSE_ = 'False';

// ---------------------------------------------------------------------------
// Period coverage helpers
// ---------------------------------------------------------------------------

/** All rent periods (YYYY-MM) a lease covers, in chronological order. */
function periodsCoveredByLease_(lease) {
  var start = rentPeriodFromDate_(lease && lease.start_date);
  var end = rentPeriodFromDate_(lease && lease.end_date);
  var periods = [];
  if (!start || !end) {return periods;}
  var current = start;
  while (current && current <= end) {
    periods.push(current);
    current = nextRentPeriod_(current);
  }
  return periods;
}

/** True when a hold's scope covers a given rent period. */
function holdCoversPeriod_(hold, period, leases) {
  if (!isValidRentPeriod_(period)) {return false;}
  // Read through the canonical scope helper so a raw (legacy or Date-typed)
  // hold object still matches the period it was written for.
  var scope = normalizeHoldScopeValue_(hold && hold.rent_period_or_lease_id);
  if (!scope) {return false;}
  if (scope === period) {return true;}
  for (var l = 0; l < (leases || []).length; l++) {
    if (leases[l].lease_id === scope && leaseCoversRentPeriod_(leases[l], period)) {
      return true;
    }
  }
  return false;
}

function isActiveHold_(hold) {
  return !!(hold && (hold.active === true || hold.active === 'True'));
}

// ---------------------------------------------------------------------------
// Readiness blockers and excluded accounts
// ---------------------------------------------------------------------------

/**
 * Compute what blocks a period from being marked READY, plus the tenants whose
 * accounts are excluded by active dispute holds.
 */
function computeReconciliationBlockers_(data, period) {
  var charges = data.Charges || [];
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];
  var holds = data.Holds || [];
  var leases = data.Leases || [];

  var blockers = [];
  var chargeMap = ledgerIndex_(charges, 'charge_id');

  // 1. Unreconciled payments allocated into this period.
  var unreconciled = [];
  for (var p = 0; p < payments.length; p++) {
    var payment = payments[p];
    if (payment.status !== PAYMENT_STATUS_UNRECONCILED_) {continue;}
    var periods = paymentRentPeriods_(payment.payment_id, allocations, chargeMap);
    if (periods.indexOf(period) !== -1) {
      unreconciled.push(payment.payment_id);
    }
  }
  if (unreconciled.length > 0) {
    blockers.push({
      type: 'UNRECONCILED_PAYMENT',
      detail: 'Unreconciled payments allocated to ' + period + ': ' + unreconciled.join(', '),
      paymentIds: unreconciled,
    });
  }

  // 2. Active dispute holds covering this period.
  var activeHoldIds = [];
  var excludedAccounts = [];
  for (var h = 0; h < holds.length; h++) {
    var hold = holds[h];
    if (!isActiveHold_(hold)) {continue;}
    if (holdCoversPeriod_(hold, period, leases)) {
      activeHoldIds.push(hold.hold_id);
      excludedAccounts.push({
        tenant_id: hold.tenant_id,
        hold_id: hold.hold_id,
        scope: hold.rent_period_or_lease_id || '',
        reason: hold.reason || 'Dispute hold',
      });
    }
  }
  if (activeHoldIds.length > 0) {
    blockers.push({
      type: 'ACTIVE_HOLD',
      detail: 'Active dispute holds block ' + period + ': ' + activeHoldIds.join(', '),
      holdIds: activeHoldIds,
    });
  }

  // 3. Proposed late fees awaiting landlord review in this period.
  var pendingFeeIds = [];
  for (var c = 0; c < charges.length; c++) {
    if (charges[c].category === FEE_CATEGORY_LATE_FEE_ &&
        charges[c].status === CHARGE_STATUS_PROPOSED_ &&
        charges[c].rent_period === period) {
      pendingFeeIds.push(charges[c].charge_id);
    }
  }
  if (pendingFeeIds.length > 0) {
    blockers.push({
      type: 'PENDING_FEE_REVIEW',
      detail: 'Late fees pending landlord review for ' + period + ': ' + pendingFeeIds.join(', '),
      chargeIds: pendingFeeIds,
    });
  }

  return {
    ready: blockers.length === 0,
    blockers: blockers,
    excludedAccounts: excludedAccounts,
  };
}

// ---------------------------------------------------------------------------
// Mark READY
// ---------------------------------------------------------------------------

function markPeriodReady_(period) {
  requireOwner_();
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['Rent period must be YYYY-MM.'], period: period || null };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var assessment = computeReconciliationBlockers_(data, period);
    if (!assessment.ready) {
      return {
        success: false,
        period: period,
        status: reconciliationStatusForPeriod_(data.Reconciliation || [], period),
        blockers: assessment.blockers,
        errors: assessment.blockers.map(function (b) { return b.detail; }),
      };
    }

    var actor = currentActor_();
    var now = ledgerNowIso_();
    var reconRows = getSheetByName_('Reconciliation') ? (getRows_('Reconciliation') || []) : [];
    var existing = null;
    for (var r = 0; r < reconRows.length; r++) {
      if (reconRows[r].rent_period === period) {existing = reconRows[r]; break;}
    }

    var before = existing ? JSON.stringify(existing) : null;
    var revision = existing ? (parseInt(existing.ledger_revision, 10) || 0) : 1;
    var next = existing || {};
    next.rent_period = period;
    next.status = 'READY';
    next.ledger_revision = revision;
    next.marked_ready_by = actor;
    next.marked_ready_at = now;
    next.invalidated_at = '';
    next.note = (existing && existing.note ? existing.note + ' | ' : '') +
      'Marked READY ' + now + '.';

    if (existing) {
      updateRowByKey_('Reconciliation', 'rent_period', period, next);
    } else {
      appendRows_('Reconciliation', [next]);
    }

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'RECONCILIATION_MARKED_READY', 'RECONCILIATION', period,
      before, JSON.stringify(next), 'Owner marked ' + period + ' READY'
    )]);

    return {
      success: true, period: period, status: 'READY',
      revision: revision, blockers: [], errors: [],
    };
  });
}

/**
 * Full reconciliation status for a period: current state, readiness blockers,
 * accounts excluded by dispute holds, and pending fee reviews.
 */
function getReconciliationStatus_(period) {
  requireOwner_();
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['Rent period must be YYYY-MM.'], period: period };
  }

  var data = readLedgerSnapshot_();
  var assessment = computeReconciliationBlockers_(data, period);
  var status = reconciliationStatusForPeriod_(data.Reconciliation || [], period);

  var pendingFees = [];
  for (var c = 0; c < (data.Charges || []).length; c++) {
    var charge = data.Charges[c];
    if (charge.category === FEE_CATEGORY_LATE_FEE_ &&
        charge.status === CHARGE_STATUS_PROPOSED_ &&
        charge.rent_period === period) {
      pendingFees.push(charge.charge_id);
    }
  }

  return {
    success: true,
    period: period,
    status: status,
    ready: assessment.ready,
    blockers: assessment.blockers,
    excludedAccounts: assessment.excludedAccounts,
    pendingFeeReviews: pendingFees,
    errors: [],
  };
}

// ---------------------------------------------------------------------------
// Dispute holds
// ---------------------------------------------------------------------------

function validateHoldScope_(scope, leases) {
  if (isValidRentPeriod_(scope)) {return true;}
  for (var i = 0; i < (leases || []).length; i++) {
    if (leases[i].lease_id === scope) {return true;}
  }
  return false;
}

function placeHold_(payload) {
  requireOwner_();
  if (!payload || typeof payload !== 'object') {
    return { success: false, errors: ['Hold data is required.'], hold_id: null };
  }

  var tenantId = typeof payload.tenant_id === 'string' ? payload.tenant_id.trim() : '';
  var rawScope = payload.rent_period_or_lease_id;
  var reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';

  if (!isValidId_('tenant_id', tenantId)) {
    return { success: false, errors: ['tenant_id must be in T-### format.'], hold_id: null };
  }
  if (typeof rawScope !== 'string') {
    // A Date or number here would mean a client sent a coerced value. Refuse
    // and say so rather than guessing which period it was meant to be.
    return {
      success: false, hold_id: null,
      errors: ['rent_period_or_lease_id must be a YYYY-MM period or lease_id text value, not a date or number.'],
    };
  }
  var scope = rawScope.trim();
  if (!scope) {
    return { success: false, errors: ['rent_period_or_lease_id is required.'], hold_id: null };
  }
  if (!reason) {
    return { success: false, errors: ['A reason is required for a hold.'], hold_id: null };
  }
  if (reason.length > 500) {
    return { success: false, errors: ['Hold reason must be 500 characters or fewer.'], hold_id: null };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    if (!findTenantRow_(data.Tenants || [], tenantId)) {
      return { success: false, errors: ['Tenant ' + tenantId + ' does not exist.'], hold_id: null };
    }
    if (!validateHoldScope_(scope, data.Leases || [])) {
      return {
        success: false, hold_id: null,
        errors: ['rent_period_or_lease_id must be a YYYY-MM period or an existing lease_id.'],
      };
    }

    var holds = data.Holds || [];
    var existingIds = [];
    for (var i = 0; i < holds.length; i++) {existingIds.push(holds[i].hold_id);}
    var holdId = nextLedgerId_('HLD-', 3, existingIds);

    var now = ledgerNowIso_();
    var row = {};
    var cols = TAB_SCHEMAS_.Holds.columns;
    for (var c = 0; c < cols.length; c++) {row[cols[c]] = '';}
    row.hold_id = holdId;
    row.tenant_id = tenantId;
    row.rent_period_or_lease_id = scope;
    row.reason = reason;
    row.active = HOLD_ACTIVE_TRUE_;
    row.created_at = now;
    row.cleared_at = '';

    appendRows_('Holds', [row]);

    var affected = isValidRentPeriod_(scope) ? [scope] : periodsCoveredByLease_(
      ledgerIndex_(data.Leases || [], 'lease_id')[scope]
    );
    var invalidation = invalidateReconciliationUnderLock_(
      affected, 'Hold ' + holdId + ' placed'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'HOLD_PLACED', 'HOLD', holdId, null, JSON.stringify(row),
      reason + ' (' + scope + ')'
    )]);

    return {
      success: true, hold_id: holdId, tenant_id: tenantId, scope: scope,
      active: true, invalidated: invalidation.invalidated, errors: [],
    };
  });
}

function clearHold_(holdId, reason) {
  requireOwner_();
  if (!isValidId_('hold_id', holdId)) {
    return { success: false, errors: ['hold_id must be in HLD-### format.'], hold_id: holdId };
  }
  var cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    return { success: false, errors: ['A reason is required to clear a hold.'], hold_id: holdId };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var holds = data.Holds || [];
    var hold = null;
    for (var i = 0; i < holds.length; i++) {
      if (holds[i].hold_id === holdId) {hold = holds[i]; break;}
    }
    if (!hold) {
      return { success: false, errors: ['Hold ' + holdId + ' does not exist.'], hold_id: holdId };
    }
    if (!isActiveHold_(hold)) {
      return { success: true, alreadyCleared: true, hold_id: holdId, errors: [] };
    }

    var before = JSON.stringify(hold);
    var now = ledgerNowIso_();
    var scope = hold.rent_period_or_lease_id || '';
    hold.active = HOLD_ACTIVE_FALSE_;
    hold.cleared_at = now;

    updateRowByKey_('Holds', 'hold_id', holdId, hold);

    var leases = data.Leases || [];
    var affected = isValidRentPeriod_(scope) ? [scope] : periodsCoveredByLease_(
      ledgerIndex_(leases, 'lease_id')[scope]
    );
    var invalidation = invalidateReconciliationUnderLock_(
      affected, 'Hold ' + holdId + ' cleared'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'HOLD_CLEARED', 'HOLD', holdId, before, JSON.stringify(hold), cleanReason
    )]);

    return {
      success: true, alreadyCleared: false, hold_id: holdId,
      active: false, invalidated: invalidation.invalidated, errors: [],
    };
  });
}

/**
 * List dispute holds.
 *
 * Filters:
 *   tenantId   exact tenant
 *   scope      exact canonical scope (YYYY-MM period or lease_id)
 *   period     holds that apply to that accounting period: period-scoped
 *              holds for it plus lease-scoped holds whose lease covers it
 *   activeOnly active holds only
 *
 * Values are returned in canonical, JSON-serializable form. A stored scope
 * that is neither a period nor a known lease is listed with `scope_kind:
 * 'INVALID'` and reported in `warnings`; it is never guessed into a period.
 */
/**
 * Build hold rows from an already-read snapshot. The dashboard uses this to
 * avoid a second workbook read; listHolds_ remains the owner-gated RPC entry.
 */
function buildHolds_(data, filters) {
  filters = filters || {};
  var holds = data.Holds || [];
  var tenants = ledgerIndex_(data.Tenants || [], 'tenant_id');
  var leases = data.Leases || [];
  var leaseById = ledgerIndex_(leases, 'lease_id');

  var warnings = [];
  if (filters.period !== undefined && filters.period !== '' && !isValidRentPeriod_(filters.period)) {
    return {
      holds: [], totalCount: 0, filters: filters,
      warnings: [{
        field: 'period', value: String(filters.period),
        detail: 'Period filter is not a YYYY-MM accounting period.',
      }],
    };
  }

  var rows = [];
  for (var i = 0; i < holds.length; i++) {
    var hold = holds[i];
    var scope = normalizeHoldScopeValue_(hold.rent_period_or_lease_id);
    if (filters.tenantId && hold.tenant_id !== filters.tenantId) {continue;}
    if (filters.scope && scope !== filters.scope) {continue;}
    if (filters.period && !holdCoversPeriod_(hold, filters.period, leases)) {continue;}
    if (filters.activeOnly === true && !isActiveHold_(hold)) {continue;}

    var scopeKind = 'INVALID';
    if (isValidRentPeriod_(scope)) {
      scopeKind = 'PERIOD';
    } else if (leaseById[scope]) {
      scopeKind = 'LEASE';
    }
    var scopeWarning = '';
    if (scopeKind === 'INVALID') {
      scopeWarning = 'Scope "' + scope + '" is not a YYYY-MM period or a known lease.';
      warnings.push({
        hold_id: hold.hold_id, field: 'rent_period_or_lease_id',
        value: scope, detail: scopeWarning,
      });
    }

    var tenant = tenants[hold.tenant_id];
    rows.push({
      hold_id: hold.hold_id,
      tenant_id: hold.tenant_id,
      tenant_name: tenant ? jsonSafeValue_(tenant.name || '') : '',
      rent_period_or_lease_id: scope,
      scope_kind: scopeKind,
      scope_warning: scopeWarning,
      reason: jsonSafeValue_(hold.reason || ''),
      active: isActiveHold_(hold),
      created_at: normalizeTimestampValue_(hold.created_at),
      cleared_at: normalizeTimestampValue_(hold.cleared_at),
    });
  }

  rows.sort(function (a, b) {
    if (a.hold_id < b.hold_id) {return -1;}
    if (a.hold_id > b.hold_id) {return 1;}
    return 0;
  });

  return { holds: rows, totalCount: rows.length, filters: filters, warnings: warnings };
}

/** List dispute holds, optionally scoped to a period. */
function listHolds_(filters) {
  requireOwner_();
  return buildHolds_(readLedgerSnapshot_(), filters);
}
