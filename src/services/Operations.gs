/**
 * Durable operation tracking and bounded recovery for audited business
 * mutations (INC-12, FR-05 integrity).
 *
 * A business mutation and its AuditLog row are separate spreadsheet writes.
 * Google Sheets gives no transaction across tabs. To keep a partial failure
 * detectable, truthful and recoverable, every tracked mutation:
 *
 *   1. validates fully (no writes),
 *   2. appends an OPERATION_STARTED control row to the existing AuditLog
 *      (durable evidence) before the first business write,
 *   3. performs its business write(s),
 *   4. appends the business audit row(s) together with an OPERATION_COMMITTED
 *      control row in one final append.
 *
 * If the process dies between (2) and (4), the STARTED row survives and
 * `getOperationRecoveryReport_` classifies the actual persisted rows against
 * the recorded intent. `reconcileOperation_` can safely complete a missing
 * audit or mark a no-op failure; it never overwrites a later change and never
 * fabricates a business audit for a change that did not happen.
 *
 * The control rows live in the existing AuditLog, so there is no second
 * operational store. The Ledger report filters them out of the business view
 * and surfaces unresolved operations separately. The system is an operational
 * audit history: locking provides serialization, not rollback.
 */

var OPERATION_STARTED_ = 'OPERATION_STARTED';
var OPERATION_COMMITTED_ = 'OPERATION_COMMITTED';
var OPERATION_FAILED_ = 'OPERATION_FAILED';
var OPERATION_RECOVERED_ = 'OPERATION_RECOVERED';
var OPERATION_RECONCILED_ = 'OPERATION_RECONCILED';
var OPERATION_ENTITY_TYPE_ = 'OPERATION';
var OPERATION_INTENT_MAX_CELL_ = 45000;
var OPERATION_RECOVERY_MAX_ = 200;
var OPERATION_ID_PATTERN_ = /^OP-\d{5}$/;

/** Deterministic, non-reversible digest (FNV-1a) for row-state comparison. */
function operationDigest_(text) {
  var hash = 2166136261;
  var source = String(text === undefined || text === null ? '' : text);
  for (var i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = (hash * 16777619) >>> 0;
  }
  return ('00000000' + hash.toString(16)).slice(-8);
}

function operationSafeRows_(tabName) {
  try {
    if (!getSheetByName_(tabName)) {return [];}
    return getRows_(tabName) || [];
  } catch (_e) {
    return [];
  }
}

function operationTrim_(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

/** Next unused operation id (OP-#####) from the existing control rows. */
function operationNextId_(auditRows) {
  var max = 0;
  for (var i = 0; i < (auditRows || []).length; i++) {
    var row = auditRows[i];
    if (operationTrim_(row.entity_type) !== OPERATION_ENTITY_TYPE_) {continue;}
    var match = operationTrim_(row.entity_id).match(/^OP-(\d+)$/);
    if (match) {
      var n = parseInt(match[1], 10);
      if (n > max) {max = n;}
    }
  }
  var text = String(max + 1);
  while (text.length < 5) {text = '0' + text;}
  return 'OP-' + text;
}

/**
 * Canonical per-tab digest of the fields a tracked mutation changed. Only the
 * digest is persisted; contact values never appear in the operation evidence.
 */
function operationRowDigest_(tab, row) {
  if (!row) {return '';}
  if (tab === 'Tenants') {
    // The FR-04 change signature deliberately excludes consent/opt-out so an
    // ordinary tenant edit does not count as a consent change. Operation
    // tracking must include them: otherwise an interrupted authorization that
    // never persisted would still match its intended after-state and recovery
    // could append a false TENANT_SMS_AUTHORIZED audit.
    return operationDigest_('T|' + tenantBusinessSignature_(row) + '|' +
      operationTrim_(row.sms_consent) + '|' + operationTrim_(row.sms_opt_out) + '|' +
      operationTrim_(row.reminders_paused) + '|' +
      operationTrim_(row.reminders_paused_reason) + '|' +
      operationTrim_(row.reminders_paused_until));
  }
  if (tab === 'Leases') {
    return operationDigest_('L|' + leaseBusinessSignature_(row));
  }
  if (tab === 'Properties') {
    return operationDigest_('P|' + [
      row.property_label, row.address_1, row.unit, row.city, row.state, row.zip,
      propertyIsActive_(row) ? 'True' : 'False',
    ].map(operationTrim_).join('|'));
  }
  if (tab === 'OutstandingRent') {
    return operationDigest_('O|' + [
      row.tenant_id, row.lease_id, row.rent_period,
      row.amount_cents, normalizeDateOnlyValue_(row.as_of_date),
    ].map(operationTrim_).join('|'));
  }
  if (tab === 'Charges') {
    // `note` carries the approval/waiver/adjustment and timestamp, so two
    // otherwise-identical retries remain distinguishable.
    return operationDigest_('C|' + [
      row.charge_id, row.lease_id, row.tenant_id, row.rent_period, row.category,
      row.amount_cents, row.status, row.unique_key, row.note,
    ].map(operationTrim_).join('|'));
  }
  var keys = Object.keys(row).sort();
  var parts = [];
  for (var i = 0; i < keys.length; i++) {
    parts.push(keys[i] + '=' + operationTrim_(row[keys[i]]));
  }
  return operationDigest_(tab + '|' + parts.join('&'));
}

/**
 * Full-row digest used for batch replacements. Unlike the record-scoped
 * business signature, this includes the primary key, consent/opt-out flags and
 * every other persisted column, so replacing one row with a different identity
 * or a changed consent flag is detected.
 */
function operationBatchRowDigest_(tab, row) {
  var keys = Object.keys(row || {}).sort();
  var parts = [];
  for (var i = 0; i < keys.length; i++) {
    parts.push(keys[i] + '=' + operationTrim_(row[keys[i]]));
  }
  return operationDigest_(tab + '|' + parts.join('&'));
}

/**
 * Canonical digest for a whole-tab replacement (imports and other batch
 * writes). Row digests are sorted so a harmless row reorder does not look like
 * a conflicting change; the row count is included so a shorter replacement is
 * distinguishable from the previous state.
 */
function operationTabDigest_(tab, rows) {
  var digests = [];
  for (var i = 0; i < (rows || []).length; i++) {
    digests.push(operationBatchRowDigest_(tab, rows[i]));
  }
  digests.sort();
  return operationDigest_(tab + '#' + digests.length + '#' + digests.join(','));
}

/**
 * Digest the exact rows a replacement will persist: write-normalized and
 * projected onto the tab's schema columns, exactly as `setRows_` writes them.
 * Extra object keys that the sheet does not store are excluded so they cannot
 * make a completed replacement look like a conflict on recovery.
 */
function operationTabWriteDigest_(tab, rows) {
  var columns = getAllTabColumns_(tab) || [];
  var normalized = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var source = normalizeRowForWrite_(tab, rows[i]);
    var projected = {};
    for (var c = 0; c < columns.length; c++) {
      var column = columns[c];
      projected[column] = source[column] !== undefined ? source[column] : '';
    }
    normalized.push(projected);
  }
  return operationTabDigest_(tab, normalized);
}

/** Strip contact-shaped text and cap the length of a stored error message. */
function operationRedactError_(message) {
  var text = String(message === undefined || message === null ? '' : message);
  text = text.replace(
    /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g,
    '[redacted-email]'
  );
  text = text.replace(/\+[1-9]\d{7,14}/g, '[redacted-phone]');
  text = text.replace(/\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/g, '[redacted-phone]');
  if (text.length > 500) {text = text.slice(0, 500);}
  return text;
}

/**
 * Build the durable STARTED record without appending it. `auditRows` supplies
 * the operation sequence; the caller persists the returned entry under the
 * script lock.
 */
function prepareTrackedOperation_(action, entityType, entityId, intent, actor, auditRows) {
  var operationId = operationNextId_(auditRows || []);
  var payload = {};
  for (var key in (intent || {})) {
    if (Object.prototype.hasOwnProperty.call(intent, key)) {payload[key] = intent[key];}
  }
  payload.v = 1;
  payload.action = action;
  payload.entity_type = entityType;
  payload.entity_id = entityId;
  payload.actor = actor || currentActor_();
  payload.at = new Date().toISOString();
  var text = JSON.stringify(payload);
  if (text.length > OPERATION_INTENT_MAX_CELL_) {
    payload.audit = [];
    payload.audit_embedded = false;
    payload.note = 'Intent exceeded the audit cell limit; audit payloads were not embedded.';
    text = JSON.stringify(payload);
  }
  var entry = buildAuditEntry_(
    OPERATION_STARTED_, OPERATION_ENTITY_TYPE_, operationId, null, text,
    'Operation started: ' + action + ' ' + entityType + ' ' + entityId, payload.actor
  );
  entry.at = payload.at;
  return {
    operation_id: operationId, at: payload.at, intent: payload, actor: payload.actor,
    entry: entry,
  };
}

/**
 * Append the durable STARTED marker. The caller holds the script lock. If this
 * append fails it throws, so no business write can proceed without recovery
 * evidence. Returns { operation_id, at, intent }.
 */
function beginTrackedOperationUnderLock_(action, entityType, entityId, intent, actor) {
  var started = prepareTrackedOperation_(
    action, entityType, entityId, intent, actor, operationSafeRows_('AuditLog')
  );
  appendAuditEntriesUnderLock_([started.entry]);
  return {
    operation_id: started.operation_id, at: started.at,
    intent: started.intent, actor: started.actor,
  };
}

/**
 * Append the business audit row(s) and the COMMITTED marker in one append.
 * A single append keeps success evidence and its completion marker together.
 */
function commitTrackedOperationUnderLock_(operationId, businessEntries, actor) {
  var entries = (businessEntries || []).slice();
  // Correlate every business event of a multi-record operation with the one
  // operation identifier, using the existing reason text (no new column).
  for (var i = 0; i < entries.length; i++) {
    var reason = operationTrim_(entries[i].reason);
    if (reason.indexOf(operationId) === -1) {
      entries[i].reason = (reason ? reason + ' ' : '') + '[op ' + operationId + ']';
    }
  }
  entries.push(buildAuditEntry_(
    OPERATION_COMMITTED_, OPERATION_ENTITY_TYPE_, operationId, null,
    JSON.stringify({ operation_id: operationId, at: new Date().toISOString() }),
    'Operation committed', actor || undefined
  ));
  appendAuditEntriesUnderLock_(entries);
}

/** Best-effort FAILED marker; never masks the original error. */
function markTrackedOperationFailureUnderLock_(operationId, detail) {
  detail = detail || {};
  var payload = {
    operation_id: operationId,
    classification: detail.classification || 'FAILED',
    message: operationRedactError_(detail.message),
    entity_states: detail.entity_states || [],
    at: new Date().toISOString(),
  };
  try {
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      OPERATION_FAILED_, OPERATION_ENTITY_TYPE_, operationId, null,
      JSON.stringify(payload), 'Operation failed: ' + payload.classification
    )]);
  } catch (_e) {
    // The STARTED row remains the durable evidence for later recovery.
  }
}

/**
 * Persisted business tabs needed to classify an interrupted operation. Pass a
 * tab list to read exactly the worksheets a batch operation touched; without
 * one, the five tabs used by record-scoped tracked mutations are read.
 */
function operationRecoveryData_(tabNames) {
  var names = (tabNames && tabNames.length)
    ? tabNames
    : ['Tenants', 'Leases', 'Properties', 'OutstandingRent', 'Charges'];
  var data = {};
  for (var i = 0; i < names.length; i++) {
    if (Object.prototype.hasOwnProperty.call(data, names[i])) {continue;}
    data[names[i]] = operationSafeRows_(names[i]);
  }
  return data;
}

/** Tabs referenced by a recorded intent, for recovery reads. */
function operationIntentTabs_(intent) {
  var tabs = [];
  var writes = (intent && intent.writes) || [];
  for (var i = 0; i < writes.length; i++) {
    var tab = operationTrim_(writes[i] && writes[i].tab);
    if (tab && tabs.indexOf(tab) === -1) {tabs.push(tab);}
  }
  return tabs;
}

function operationTabsForStartedRows_(startedRows) {
  var tabs = [];
  for (var i = 0; i < (startedRows || []).length; i++) {
    var intent = parseOperationIntent_(startedRows[i] && startedRows[i].after_redacted);
    var referenced = operationIntentTabs_(intent);
    for (var j = 0; j < referenced.length; j++) {
      if (tabs.indexOf(referenced[j]) === -1) {tabs.push(referenced[j]);}
    }
  }
  return tabs;
}

function parseOperationIntent_(value) {
  try {
    var parsed = JSON.parse(String(value || ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_e) {
    return null;
  }
}

/** Find one row by primary-key field. */
function operationFindRow_(rows, keyField, key) {
  for (var i = 0; i < (rows || []).length; i++) {
    if (operationTrim_(rows[i][keyField]) === operationTrim_(key)) {return rows[i];}
  }
  return null;
}

/**
 * The affected tabs plus the canonical tabs needed to validate their
 * relationships and financial invariants. The closure is deterministic.
 */
function operationConsistencyTabs_(tabNames) {
  var queue = (tabNames || []).slice();
  var wanted = [];
  function add(name) {
    if (name && wanted.indexOf(name) === -1) {
      wanted.push(name);
      queue.push(name);
    }
  }
  for (var i = 0; i < queue.length; i++) {
    var tab = queue[i];
    add(tab);
    // Follow the canonical relationship closure, not only the tabs named in
    // the intent: removing or replacing a parent record can orphan its
    // children, and changing an amount can invalidate an allocation invariant.
    if (tab === 'Tenants') {add('Properties'); add('Leases');}
    else if (tab === 'Leases') {add('Tenants'); add('Charges');}
    else if (tab === 'Charges') {
      add('Leases'); add('Tenants'); add('Allocations'); add('Payments');
    } else if (tab === 'Payments') {
      add('Tenants'); add('Allocations'); add('Charges');
    } else if (tab === 'Allocations') {add('Payments'); add('Charges');}
    else if (tab === 'Holds') {add('Tenants');}
    else if (tab === 'OutstandingRent') {add('Tenants'); add('Leases');}
    else if (tab === 'Properties') {add('Tenants');}
  }
  return wanted;
}

function operationIdSet_(rows, field) {
  var ids = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var value = operationTrim_(rows[i][field]);
    if (value && ids.indexOf(value) === -1) {ids.push(value);}
  }
  return ids;
}

/**
 * Verify cross-record relationships and financial invariants over the tabs
 * affected by an operation before its suppression is lifted. Only tabs that
 * exist are validated; a missing dependency tab is reported but an affected
 * tab that cannot be read is a validation failure. No business data is written.
 *
 * Returns { ok, issues, checked, missing_tabs, unreadable_tabs }.
 */
function operationConsistencyReport_(tabNames) {
  var tabs = operationConsistencyTabs_(tabNames);
  var affected = {};
  for (var a = 0; a < (tabNames || []).length; a++) {affected[tabNames[a]] = true;}

  var rows = {};
  var missing = [];
  var unreadable = [];
  var issues = [];
  for (var i = 0; i < tabs.length; i++) {
    var tab = tabs[i];
    try {
      if (!getSheetByName_(tab)) {
        if (affected[tab]) {
          issues.push('The affected ' + tab + ' tab is unavailable.');
        } else {
          missing.push(tab);
        }
        continue;
      }
      // A header/schema mismatch makes every relationship check unreliable.
      var header = verifyTabHeaders_(tab);
      if (header.exists && header.mismatches) {
        issues.push('The ' + tab + ' header does not match the current schema.');
        continue;
      }
      rows[tab] = getRows_(tab) || [];
    } catch (_error) {
      unreadable.push(tab);
      issues.push('The ' + tab + ' tab could not be read for consistency validation.');
    }
  }

  var checked = [];

  if (rows.Tenants && rows.Properties) {
    checked.push('tenant_property_refs');
    var orphans = findOrphanedReferences_(
      rows.Tenants, 'tenant_id', 'property_id', operationIdSet_(rows.Properties, 'property_id')
    );
    for (var o = 0; o < orphans.length; o++) {
      issues.push('Tenant ' + orphans[o].id + ' references an unknown property ' +
        orphans[o].referenceValue + '.');
    }
  }

  if (rows.Leases && rows.Tenants) {
    checked.push('lease_tenant_refs');
    issues = issues.concat(validateLeaseTenantRefs_(rows.Leases, rows.Tenants));
  }

  if (rows.Charges && rows.Leases) {
    checked.push('charge_lease_refs');
    issues = issues.concat(validateChargeLeaseRefs_(rows.Charges, rows.Leases));
  }

  if (rows.Charges && rows.Tenants) {
    checked.push('charge_tenant_refs');
    var chargeOrphans = findOrphanedReferences_(
      rows.Charges, 'charge_id', 'tenant_id', operationIdSet_(rows.Tenants, 'tenant_id')
    );
    for (var c = 0; c < chargeOrphans.length; c++) {
      issues.push('Charge ' + chargeOrphans[c].id + ' references an unknown tenant ' +
        chargeOrphans[c].referenceValue + '.');
    }
  }

  if (rows.Payments && rows.Tenants) {
    checked.push('payment_tenant_refs');
    issues = issues.concat(validatePaymentTenantRefs_(rows.Payments, rows.Tenants));
  }

  var allocationRows = rows.Allocations || [];
  var paymentRows = rows.Payments || [];
  var chargeRows = rows.Charges || [];

  if (rows.Allocations && rows.Payments) {
    checked.push('allocation_payment_refs');
    issues = issues.concat(validateAllocationTotals_(paymentRows, allocationRows));
    var paymentOrphans = findOrphanedReferences_(
      allocationRows, 'allocation_id', 'payment_id', operationIdSet_(paymentRows, 'payment_id')
    );
    for (var p = 0; p < paymentOrphans.length; p++) {
      issues.push('Allocation ' + paymentOrphans[p].id + ' references an unknown payment ' +
        paymentOrphans[p].referenceValue + '.');
    }
  }

  if (rows.Allocations && rows.Charges) {
    checked.push('allocation_charge_refs');
    issues = issues.concat(validateAllocationChargeRefs_(allocationRows, chargeRows));
  }

  if (rows.Allocations && rows.Payments && rows.Charges) {
    checked.push('allocation_tenant_agreement');
    checked.push('allocation_charge_capacity');
    var paymentById = ledgerIndex_(paymentRows, 'payment_id');
    var chargeById = ledgerIndex_(chargeRows, 'charge_id');
    for (var l = 0; l < allocationRows.length; l++) {
      var allocation = allocationRows[l];
      if (operationTrim_(allocation.status) !== 'ACTIVE') {continue;}
      if (parsePositiveCents_(allocation.amount_cents) === null) {
        issues.push('Allocation ' + operationTrim_(allocation.allocation_id) +
          ' has a non-positive or malformed amount.');
      }
      var allocationCharge = chargeById[operationTrim_(allocation.charge_id)];
      var allocationPayment = paymentById[operationTrim_(allocation.payment_id)];
      if (allocationCharge && allocationPayment &&
          operationTrim_(allocationCharge.tenant_id) !==
            operationTrim_(allocationPayment.tenant_id)) {
        issues.push('Allocation ' + operationTrim_(allocation.allocation_id) +
          ' links a payment and charge that belong to different tenants.');
      }
      if (allocationCharge &&
          operationTrim_(allocationCharge.category) === 'ADJUSTMENT') {
        issues.push('Allocation ' + operationTrim_(allocation.allocation_id) +
          ' targets a credit adjustment that cannot receive money.');
      }
      if (allocationCharge &&
          operationTrim_(allocationCharge.status) !== 'POSTED') {
        issues.push('Allocation ' + operationTrim_(allocation.allocation_id) +
          ' targets a charge that is not POSTED.');
      }
    }
    for (var ch = 0; ch < chargeRows.length; ch++) {
      var charge = chargeRows[ch];
      // Credit adjustments cannot receive money; their signed amount is not a
      // capacity bound. Skip them rather than flagging 0 > a negative credit.
      if (operationTrim_(charge.category) === 'ADJUSTMENT') {continue;}
      var allocated = computeChargeAllocatedCents_(
        charge.charge_id, allocationRows, paymentRows, null
      );
      var chargeAmount = parseInt(charge.amount_cents, 10) || 0;
      if (chargeAmount < 0) {
        issues.push('Charge ' + operationTrim_(charge.charge_id) +
          ' has a negative amount outside an ADJUSTMENT credit.');
        continue;
      }
      if (allocated > chargeAmount) {
        issues.push('Allocations to charge ' + operationTrim_(charge.charge_id) +
          ' exceed its amount.');
      }
    }
  }

  if (rows.Leases) {
    checked.push('lease_rent_split');
    for (var lr = 0; lr < rows.Leases.length; lr++) {
      var lease = rows.Leases[lr];
      var total = parsePositiveCents_(lease.rent_cents);
      var tenantShare = parseNonNegativeCents_(lease.tenant_rent_cents);
      if (total !== null && tenantShare !== null && tenantShare > total) {
        issues.push('Lease ' + operationTrim_(lease.lease_id) +
          ' has a Tenant Rent greater than Total Rent.');
      }
    }
  }

  if (rows.Holds && rows.Tenants) {
    checked.push('hold_tenant_refs');
    var holdOrphans = findOrphanedReferences_(
      rows.Holds, 'hold_id', 'tenant_id', operationIdSet_(rows.Tenants, 'tenant_id')
    );
    for (var h = 0; h < holdOrphans.length; h++) {
      issues.push('Hold ' + holdOrphans[h].id + ' references an unknown tenant ' +
        holdOrphans[h].referenceValue + '.');
    }
  }

  if (rows.OutstandingRent && rows.Tenants) {
    checked.push('outstanding_tenant_refs');
    var outstandingOrphans = findOrphanedReferences_(
      rows.OutstandingRent, 'outstanding_id', 'tenant_id',
      operationIdSet_(rows.Tenants, 'tenant_id')
    );
    for (var ob = 0; ob < outstandingOrphans.length; ob++) {
      issues.push('Outstanding rent ' + outstandingOrphans[ob].id +
        ' references an unknown tenant ' + outstandingOrphans[ob].referenceValue + '.');
    }
  }
  if (rows.OutstandingRent && rows.Leases) {
    checked.push('outstanding_lease_refs');
    var outstandingLeaseOrphans = findOrphanedReferences_(
      rows.OutstandingRent, 'outstanding_id', 'lease_id',
      operationIdSet_(rows.Leases, 'lease_id')
    );
    for (var ol = 0; ol < outstandingLeaseOrphans.length; ol++) {
      issues.push('Outstanding rent ' + outstandingLeaseOrphans[ol].id +
        ' references an unknown lease ' + outstandingLeaseOrphans[ol].referenceValue + '.');
    }
  }

  return {
    ok: issues.length === 0,
    issues: issues,
    checked: checked,
    missing_tabs: missing,
    unreadable_tabs: unreadable,
  };
}

function operationConsistencyRefusal_(report) {
  return 'Cross-record or financial consistency validation failed: ' +
    report.issues.join(' ');
}

/**
 * Classify one started operation against persisted state. Pure in its inputs.
 *
 * status: COMPLETE_AUDIT_PENDING (business present, audit/commit missing),
 *         NOT_APPLIED (no business change), PARTIAL (some but not all writes),
 *         CONFLICT (a later change altered a written row), UNREADABLE.
 */
function classifyTrackedOperation_(startedRow, data, failedRow) {
  var intent = parseOperationIntent_(startedRow && startedRow.after_redacted);
  var operationId = operationTrim_(startedRow && startedRow.entity_id);
  if (!intent) {
    return {
      operation_id: operationId, status: 'UNREADABLE',
      action: '', entity_type: '', entity_id: '',
      at: normalizeTimestampValue_(startedRow && startedRow.at),
      summary: 'Operation evidence could not be read.', writes: [],
      message: 'The recorded operation evidence is unreadable and cannot be repaired automatically.',
    };
  }
  var writes = intent.writes || [];
  var states = [];
  var present = 0;
  var notApplied = 0;
  var conflicts = 0;
  for (var i = 0; i < writes.length; i++) {
    var w = writes[i] || {};
    var state;
    if (w.kind === 'replace') {
      // A batch replacement proves completion by the whole-tab digest. A crash
      // between the new rows and the removal of surplus old rows leaves a
      // digest matching neither state, which is a conflict, never "no change".
      var tabDigest = operationTabDigest_(w.tab, (data && data[w.tab]) || []);
      if (tabDigest === w.after_digest) {state = 'PRESENT';}
      else if (w.before_digest && tabDigest === w.before_digest) {state = 'NOT_APPLIED';}
      else {state = 'CONFLICT';}
    } else {
      var current = operationFindRow_((data && data[w.tab]) || [], w.key, w.id);
      if (!current) {
        // A create that never landed is a clean no-op. A row that an update
        // expected to modify but is now absent is a serious condition (for
        // example a failure inside a clear-then-write), never "nothing changed".
        state = (w.kind === 'create') ? 'NOT_APPLIED' : 'CONFLICT';
      } else {
        var digest = operationRowDigest_(w.tab, current);
        if (digest === w.after_digest) {state = 'PRESENT';}
        else if (w.before_digest && digest === w.before_digest) {state = 'NOT_APPLIED';}
        else {state = 'CONFLICT';}
      }
    }
    if (state === 'PRESENT') {present++;}
    else if (state === 'NOT_APPLIED') {notApplied++;}
    else {conflicts++;}
    states.push({
      tab: w.tab, key: w.key || '', id: w.id || '', kind: w.kind || 'update', state: state,
    });
  }

  // One operation is one consistency group unless a future requirement
  // explicitly defines independent groups. A group that contains both saved
  // and unsaved writes is SPLIT: every record may match one of its own
  // recorded states, but the records are not consistent with each other and
  // the operation must be completed or undone before suppression is lifted.
  var split = conflicts === 0 && present > 0 && notApplied > 0;
  var groupState;
  if (writes.length === 0) {groupState = 'UNREADABLE';}
  else if (conflicts > 0) {groupState = 'CONFLICT';}
  else if (present === writes.length) {groupState = 'PRESENT';}
  else if (notApplied === writes.length) {groupState = 'NOT_APPLIED';}
  else {groupState = 'SPLIT';}

  var status;
  var message;
  if (writes.length === 0) {
    status = 'UNREADABLE';
    message = 'The operation has no recorded writes and cannot be classified.';
  } else if (conflicts > 0) {
    status = 'CONFLICT';
    message = 'A written record has since changed. Review the affected record; nothing was overwritten.';
  } else if (present === writes.length) {
    status = 'COMPLETE_AUDIT_PENDING';
    message = 'The business change was saved but its activity record was not finished. It can be completed safely.';
  } else if (notApplied === writes.length) {
    status = 'NOT_APPLIED';
    message = 'No business changes were saved. The operation can be marked as not applied.';
  } else {
    status = 'PARTIAL';
    message = 'Only part of the operation was saved, so the affected records are split between ' +
      'before- and after-states. Complete or undo the remaining writes through the normal ' +
      'action, then use the safe reconcile; evidence alone cannot clear a split operation.';
  }

  // A recorded FAILED marker is authoritative about what this operation did.
  // Without this gate, an operation that failed before writing could later
  // converge (through a separate successful retry) and be mistaken for one
  // whose audit is merely missing — which would fabricate a business audit.
  if (failedRow) {
    var failedPayload = parseOperationIntent_(failedRow.after_redacted) || {};
    var recordedClass = operationTrim_(failedPayload.classification);
    if (recordedClass === 'COMPLETE_AUDIT_PENDING' && status === 'COMPLETE_AUDIT_PENDING') {
      // The business change was already present when the failure was recorded,
      // so completing the missing audit is safe.
    } else if (recordedClass === 'NOT_APPLIED') {
      status = 'FAILED_NOT_APPLIED';
      message = 'The operation failed before saving a business change; it will never be given a business audit.';
    } else if (status === 'COMPLETE_AUDIT_PENDING') {
      // The operation had failed, but a later change now matches its target —
      // most likely a separate successful retry. Never fabricate this
      // operation's audit for a change it did not perform.
      status = 'FAILED_REVIEW';
      message = 'The operation failed earlier, but a later change now matches its target. Review before closing; no business audit is added automatically.';
    } else {
      message = message + ' No business audit is added automatically.';
    }
  }

  return {
    operation_id: operationId,
    status: status,
    action: operationTrim_(intent.action),
    entity_type: operationTrim_(intent.entity_type),
    entity_id: operationTrim_(intent.entity_id),
    at: normalizeTimestampValue_(intent.at || (startedRow && startedRow.at)),
    actor: operationTrim_(intent.actor),
    summary: operationTrim_(intent.summary),
    writes: states,
    split: split,
    consistency_groups: [{
      group: 'operation',
      state: groupState,
      writes: states.map(function (write) {
        return { tab: write.tab, id: write.id, state: write.state };
      }),
    }],
    message: message,
    audit_embedded: intent.audit_embedded !== false,
  };
}

/** Index the control rows by operation id. */
function operationControlIndex_(auditRows) {
  var index = {};
  for (var i = 0; i < (auditRows || []).length; i++) {
    var row = auditRows[i];
    if (operationTrim_(row.entity_type) !== OPERATION_ENTITY_TYPE_) {continue;}
    var action = operationTrim_(row.action);
    if ([OPERATION_STARTED_, OPERATION_COMMITTED_, OPERATION_FAILED_,
      OPERATION_RECOVERED_, OPERATION_RECONCILED_].indexOf(action) === -1) {continue;}
    var id = operationTrim_(row.entity_id);
    if (!id) {continue;}
    if (!index[id]) {
      index[id] = {
        id: id, started: null, committed: null, failed: null,
        recovered: null, reconciled: null,
      };
    }
    if (action === OPERATION_STARTED_) {index[id].started = row;}
    else if (action === OPERATION_COMMITTED_) {index[id].committed = row;}
    else if (action === OPERATION_FAILED_) {index[id].failed = row;}
    else if (action === OPERATION_RECOVERED_) {index[id].recovered = row;}
    else if (action === OPERATION_RECONCILED_) {index[id].reconciled = row;}
  }
  return index;
}

/** True when this operation is still unresolved (no commit or recovery row). */
function operationIsUnresolved_(control) {
  return !!(control && control.started && !control.committed &&
    !control.recovered && !control.reconciled);
}

/** The recorded outcome of an OPERATION_RECOVERED row, or ''. */
function operationRecoveredOutcome_(row) {
  var payload = parseOperationIntent_(row && row.after_redacted) || {};
  return operationTrim_(payload.outcome);
}

/**
 * Recovery outcomes that establish trustworthy evidence: the business state
 * was verified to match, or the operation provably never changed anything. An
 * acknowledgement (ACKNOWLEDGED_*) only records owner review; it never proves
 * the affected records are consistent and must not lift notification
 * suppression on its own.
 */
var OPERATION_TRUSTWORTHY_RECOVERY_OUTCOMES_ = [
  'AUDIT_COMPLETED', 'AUDIT_ALREADY_PRESENT', 'MARKED_NOT_APPLIED',
];

function operationIsNotificationBlocking_(control) {
  if (!control || !control.started) {return false;}
  if (control.committed || control.reconciled) {return false;}
  if (control.recovered &&
      OPERATION_TRUSTWORTHY_RECOVERY_OUTCOMES_.indexOf(
        operationRecoveredOutcome_(control.recovered)) !== -1) {
    return false;
  }
  return true;
}

/** Tabs whose unresolved write can make notification eligibility untrustworthy. */
var OPERATION_NOTIFICATION_TABS_ = [
  'Tenants', 'Leases', 'Properties', 'OutstandingRent', 'Charges',
  'Payments', 'Allocations', 'Holds', 'Reconciliation',
];

function operationTenantIdsForRecord_(tab, id, data) {
  if (tab === 'Tenants') {return [String(id)];}
  if (tab === 'Leases') {
    var leases = (data && data.Leases) || [];
    for (var l = 0; l < leases.length; l++) {
      if (operationTrim_(leases[l].lease_id) === operationTrim_(id)) {
        return [String(leases[l].tenant_id || '')];
      }
    }
    return null;
  }
  if (tab === 'Charges') {
    var charges = (data && data.Charges) || [];
    for (var c = 0; c < charges.length; c++) {
      if (operationTrim_(charges[c].charge_id) === operationTrim_(id)) {
        return [String(charges[c].tenant_id || '')];
      }
    }
    return null;
  }
  if (tab === 'Payments') {
    var payments = (data && data.Payments) || [];
    for (var p = 0; p < payments.length; p++) {
      if (operationTrim_(payments[p].payment_id) === operationTrim_(id)) {
        return [String(payments[p].tenant_id || '')];
      }
    }
    return null;
  }
  if (tab === 'Allocations') {
    var allocations = (data && data.Allocations) || [];
    for (var a = 0; a < allocations.length; a++) {
      if (operationTrim_(allocations[a].allocation_id) === operationTrim_(id)) {
        return operationTenantIdsForRecord_('Payments', allocations[a].payment_id, data);
      }
    }
    return null;
  }
  if (tab === 'OutstandingRent') {
    var rows = (data && data.OutstandingRent) || [];
    for (var o = 0; o < rows.length; o++) {
      if (operationTrim_(rows[o].outstanding_id) === operationTrim_(id)) {
        return [String(rows[o].tenant_id || '')];
      }
    }
    return null;
  }
  if (tab === 'Holds') {
    var holds = (data && data.Holds) || [];
    for (var h = 0; h < holds.length; h++) {
      if (operationTrim_(holds[h].hold_id) === operationTrim_(id)) {
        return [String(holds[h].tenant_id || '')];
      }
    }
    return null;
  }
  return [];
}

/** True when an unresolved intent can change notification eligibility. */
function operationIntentAffectsNotifications_(intent) {
  var writes = (intent && intent.writes) || [];
  if (!intent || writes.length === 0) {return true;}
  for (var i = 0; i < writes.length; i++) {
    if (OPERATION_NOTIFICATION_TABS_.indexOf(operationTrim_(writes[i].tab)) !== -1) {
      return true;
    }
  }
  return false;
}

function addOperationIntentScope_(control, data, scope) {
  var intent = parseOperationIntent_(control.started && control.started.after_redacted);
  var writes = (intent && intent.writes) || [];
  if (!intent || writes.length === 0) {scope.global = true; return;}
  for (var i = 0; i < writes.length; i++) {
    var write = writes[i] || {};
    var tab = operationTrim_(write.tab);
    if (write.kind === 'replace') {
      if (OPERATION_NOTIFICATION_TABS_.indexOf(tab) !== -1) {scope.global = true;}
      continue;
    }
    if (tab === 'Properties') {
      scope.propertyIds[operationTrim_(write.id)] = true;
      continue;
    }
    if (tab === 'Reconciliation') {
      // A period-level readiness write can change overdue eligibility for every
      // tenant in that period; its affected tenant set is not row-scoped.
      scope.global = true;
      continue;
    }
    if (OPERATION_NOTIFICATION_TABS_.indexOf(tab) === -1) {continue;}
    var tenantIds = operationTenantIdsForRecord_(tab, write.id, data);
    if (tenantIds === null) {
      // The affected record is no longer present, so the affected tenant
      // cannot be identified reliably. Fail closed for the whole run.
      scope.global = true;
      continue;
    }
    for (var t = 0; t < tenantIds.length; t++) {
      if (tenantIds[t]) {scope.tenantIds[tenantIds[t]] = true;}
    }
    if (tab === 'Leases') {scope.leaseIds[operationTrim_(write.id)] = true;}
  }
}

/**
 * Pure scope of unresolved operations that can affect notifications. Callers
 * never write here. `global` means the affected records could not be
 * established; every candidate is then held.
 */
function computeUnresolvedOperationScope_(auditRows, data) {
  var scope = {
    blocking: false, global: false,
    tenantIds: {}, leaseIds: {}, propertyIds: {}, operationIds: [],
  };
  var index = operationControlIndex_(auditRows || []);
  var ids = Object.keys(index).sort();
  for (var i = 0; i < ids.length; i++) {
    var control = index[ids[i]];
    if (!operationIsNotificationBlocking_(control)) {continue;}
    var relevanceIntent = parseOperationIntent_(control.started && control.started.after_redacted);
    if (!operationIntentAffectsNotifications_(relevanceIntent)) {continue;}
    scope.blocking = true;
    scope.operationIds.push(ids[i]);
    addOperationIntentScope_(control, data || {}, scope);
  }
  return scope;
}

function operationReportSort_(left, right) {
  var lm = Date.parse(left.at || '') || 0;
  var rm = Date.parse(right.at || '') || 0;
  if (lm !== rm) {return rm - lm;}
  return left.operation_id < right.operation_id ? -1 : 1;
}

/**
 * Owner-visible list of unresolved operations and of operations that still
 * suppress notifications. An acknowledged operation is no longer "unresolved"
 * for the recovery queue, but it remains notification-blocking until evidence
 * is recorded, so it is returned separately instead of disappearing.
 */
function getOperationRecoveryReport_() {
  requireOwner_();
  var auditRows = operationSafeRows_('AuditLog');
  var index = operationControlIndex_(auditRows);
  var ids = Object.keys(index).sort();
  var unresolvedStarteds = [];
  var blockingStarteds = [];
  for (var u = 0; u < ids.length; u++) {
    var controlForRead = index[ids[u]];
    if (operationIsUnresolved_(controlForRead)) {
      unresolvedStarteds.push(controlForRead.started);
    }
    if (operationIsNotificationBlocking_(controlForRead) &&
        operationIntentAffectsNotifications_(parseOperationIntent_(
          controlForRead.started && controlForRead.started.after_redacted))) {
      blockingStarteds.push(controlForRead.started);
    }
  }
  var readStarteds = unresolvedStarteds.concat(blockingStarteds);
  var data = readStarteds.length
    ? operationRecoveryData_(operationTabsForStartedRows_(readStarteds))
    : {};
  var all = [];
  var blocking = [];
  var blockingIds = [];
  for (var i = 0; i < ids.length; i++) {
    var control = index[ids[i]];
    var unresolved = operationIsUnresolved_(control);
    var notificationBlocking = operationIsNotificationBlocking_(control) &&
      operationIntentAffectsNotifications_(parseOperationIntent_(
        control.started && control.started.after_redacted));
    if (!unresolved && !notificationBlocking) {continue;}
    var classified = classifyTrackedOperation_(control.started, data, control.failed);
    classified.notification_blocking = notificationBlocking;
    classified.acknowledged = !unresolved && !!control.recovered && !control.committed &&
      !control.reconciled;
    if (unresolved) {all.push(classified);}
    if (notificationBlocking) {blocking.push(classified); blockingIds.push(ids[i]);}
  }
  all.sort(operationReportSort_);
  blocking.sort(operationReportSort_);
  var operations = all.length > OPERATION_RECOVERY_MAX_
    ? all.slice(0, OPERATION_RECOVERY_MAX_) : all;
  var blockingOperations = blocking.length > OPERATION_RECOVERY_MAX_
    ? blocking.slice(0, OPERATION_RECOVERY_MAX_) : blocking;
  return {
    success: true,
    operations: operations,
    unresolved_count: all.length,
    blocking_operations: blockingOperations,
    blocking_count: blocking.length,
    notification_blocking_count: blocking.length,
    notification_blocking_ids: blockingIds,
    truncated: all.length > operations.length,
    blocking_truncated: blocking.length > blockingOperations.length,
    errors: [],
  };
}

/**
 * Compare two business-audit payloads. A retry legitimately writes a new
 * `updated_at`, so the exact JSON differs even though the business values are
 * identical. Ignoring only the volatile write timestamp prevents recovery from
 * appending a duplicate audit for a change the retry already recorded, while
 * every business field and identifier must still match.
 */
function operationAuditPayloadsEquivalent_(recorded, planned) {
  var left = operationTrim_(recorded);
  var right = operationTrim_(planned);
  if (left === right) {return true;}
  var a = parseOperationIntent_(left);
  var b = parseOperationIntent_(right);
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {return false;}
  var keysA = Object.keys(a).sort();
  var keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) {return false;}
  for (var i = 0; i < keysA.length; i++) {
    var key = keysA[i];
    if (key !== keysB[i]) {return false;}
    if (key === 'updated_at') {continue;}
    if (operationTrim_(a[key]) !== operationTrim_(b[key])) {return false;}
  }
  return true;
}

/** True when an equivalent business audit row is already recorded. */
function operationAuditAlreadyRecorded_(auditRows, planned) {
  for (var i = 0; i < (auditRows || []).length; i++) {
    var row = auditRows[i];
    if (operationTrim_(row.action) !== operationTrim_(planned.action)) {continue;}
    if (operationTrim_(row.entity_type) !== operationTrim_(planned.entity_type)) {continue;}
    if (operationTrim_(row.entity_id) !== operationTrim_(planned.entity_id)) {continue;}
    if (operationAuditPayloadsEquivalent_(row.after_redacted, planned.after)) {return true;}
  }
  return false;
}

/**
 * Owner-authorized reconciliation of one unresolved operation under the lock.
 * Safe outcomes are applied automatically; PARTIAL/CONFLICT require an explicit
 * acknowledge with a reason and never change business data.
 */
function reconcileOperation_(operationId, options) {
  requireOwner_();
  options = options || {};
  var id = operationTrim_(operationId);
  if (!OPERATION_ID_PATTERN_.test(id)) {
    return { success: false, errors: ['operation_id must be OP-#####.'], operation_id: id };
  }
  return withLock_(function () {
    var auditRows = operationSafeRows_('AuditLog');
    var index = operationControlIndex_(auditRows);
    var control = index[id];
    if (!control || !control.started) {
      return { success: false, operation_id: id, errors: ['Operation ' + id + ' was not found.'] };
    }
    if (control.committed || control.reconciled) {
      return { success: true, operation_id: id, already_resolved: true, errors: [] };
    }
    // An acknowledgement records review only and never clears suppression.
    // Continue classifying an acknowledged operation so that completing or
    // undoing its writes can still restore eligibility through a safe path.
    if (control.recovered &&
        OPERATION_TRUSTWORTHY_RECOVERY_OUTCOMES_.indexOf(
          operationRecoveredOutcome_(control.recovered)) !== -1) {
      return { success: true, operation_id: id, already_resolved: true, errors: [] };
    }

    var intentForRead = parseOperationIntent_(control.started.after_redacted);
    var classification = classifyTrackedOperation_(
      control.started,
      operationRecoveryData_(operationIntentTabs_(intentForRead)),
      control.failed
    );
    var now = new Date().toISOString();
    var actor = currentActor_();

    if (classification.status === 'COMPLETE_AUDIT_PENDING') {
      var consistency = operationConsistencyReport_(operationIntentTabs_(intentForRead));
      if (!consistency.ok) {
        return {
          success: false, operation_id: id, outcome: classification.status,
          classification: classification, consistency: consistency,
          errors: [operationConsistencyRefusal_(consistency)],
        };
      }
      var intent = parseOperationIntent_(control.started.after_redacted) || {};
      if (intent.audit_embedded === false) {
        return {
          success: false, operation_id: id, outcome: classification.status,
          classification: classification,
          errors: ['The business change is present, but its audit payload was not recorded and cannot be reconstructed.'],
        };
      }
      var entries = [];
      var planned = intent.audit || [];
      var originalAt = operationTrim_(intent.at) || operationTrim_(control.started.at);
      var auditsAdded = 0;
      for (var a = 0; a < planned.length; a++) {
        if (operationAuditAlreadyRecorded_(auditRows, planned[a])) {continue;}
        var businessEntry = buildAuditEntry_(
          planned[a].action, planned[a].entity_type, planned[a].entity_id,
          planned[a].before, planned[a].after,
          operationTrim_(planned[a].reason) + ' (recovered)', intent.actor
        );
        // Preserve the original operation time; only the recovery marker uses
        // the reconciliation time. Recovery never falsifies when it happened.
        if (originalAt) {businessEntry.at = originalAt;}
        entries.push(businessEntry);
        auditsAdded++;
      }
      var outcome = auditsAdded > 0 ? 'AUDIT_COMPLETED' : 'AUDIT_ALREADY_PRESENT';
      entries.push(buildAuditEntry_(
        OPERATION_RECOVERED_, OPERATION_ENTITY_TYPE_, id, null,
        JSON.stringify({
          operation_id: id, outcome: outcome, recovered_by: actor, at: now,
          consistency: {
            checked: consistency.checked,
            missing_tabs: consistency.missing_tabs,
            issues: consistency.issues,
          },
        }),
        'Operation recovered: business change confirmed, audit completed', actor
      ));
      appendAuditEntriesUnderLock_(entries);
      return {
        success: true, operation_id: id, outcome: outcome,
        audits_added: auditsAdded, consistency: consistency, errors: [],
      };
    }

    if (classification.status === 'NOT_APPLIED' ||
        classification.status === 'FAILED_NOT_APPLIED') {
      if (classification.split) {
        return {
          success: false, operation_id: id, outcome: classification.status,
          classification: classification,
          errors: ['The live records are split between saved and unsaved states. ' +
            'Complete or undo the remaining writes before marking the operation ' +
            'as not applied; a recorded failure class cannot override a split state.'],
        };
      }
      var consistency = operationConsistencyReport_(operationIntentTabs_(intentForRead));
      if (!consistency.ok) {
        return {
          success: false, operation_id: id, outcome: classification.status,
          classification: classification, consistency: consistency,
          errors: [operationConsistencyRefusal_(consistency)],
        };
      }
      // Either the process died before the business write, or the failure
      // marker already recorded that nothing was saved. Never add a business
      // audit for an operation that did not change business data.
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        OPERATION_RECOVERED_, OPERATION_ENTITY_TYPE_, id, null,
        JSON.stringify({
          operation_id: id, outcome: 'MARKED_NOT_APPLIED', recovered_by: actor, at: now,
          consistency: {
            checked: consistency.checked,
            missing_tabs: consistency.missing_tabs,
            issues: consistency.issues,
          },
        }),
        'Operation recovered: no business change was saved', actor
      )]);
      return {
        success: true, operation_id: id, outcome: 'MARKED_NOT_APPLIED',
        consistency: consistency, errors: [],
      };
    }

    // PARTIAL / CONFLICT / UNREADABLE: never guess. Require an explicit review.
    var reason = operationTrim_(options.reason);
    if (options.acknowledge === true) {
      if (!reason) {
        return {
          success: false, operation_id: id, outcome: classification.status,
          classification: classification,
          errors: ['A reason is required to acknowledge an unresolved operation.'],
        };
      }
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        OPERATION_RECOVERED_, OPERATION_ENTITY_TYPE_, id, null,
        JSON.stringify({
          operation_id: id, outcome: 'ACKNOWLEDGED_' + classification.status,
          recovered_by: actor, at: now, reason: operationRedactError_(reason),
        }),
        'Operation reviewed and acknowledged: ' + classification.status, actor
      )]);
      return {
        success: true, operation_id: id,
        outcome: 'ACKNOWLEDGED_' + classification.status, errors: [],
      };
    }
    return {
      success: false, operation_id: id, outcome: classification.status,
      classification: classification,
      errors: [classification.message + ' Acknowledge with a reason after manual review if it cannot be repaired.'],
    };
  });
}

/**
 * Owner-authorized reconciliation with explicit evidence. An acknowledgement
 * records review only; this action records the separate evidence (an evidence
 * reference and reason) that is required before notifications affected by the
 * operation become eligible again. It never changes business data and never
 * fabricates a business audit.
 *
 * Evidence alone is not sufficient: the affected records must be in a state
 * the application can verify. Every recorded write must match exactly its
 * before-state or its after-state. A write that matches neither (CONFLICT),
 * an unreadable intent, or a business change whose audit is outstanding cannot
 * be cleared by an owner note:
 *  - COMPLETE_AUDIT_PENDING must use the safe reconcile, which completes the
 *    missing business audit first.
 *  - NOT_APPLIED / FAILED_NOT_APPLIED must use the safe reconcile, which marks
 *    the operation as not applied.
 *  - CONFLICT / UNREADABLE cannot establish record consistency; repair or
 *    complete the affected operation first.
 *  - PARTIAL is a split consistency group (some writes present, some not). Even
 *    when every record matches one of its own recorded states, the records do
 *    not agree with each other, so evidence alone is refused. Complete or undo
 *    the remaining writes through the normal action first.
 * Only a FAILED_REVIEW (all records present) may be reconciled with
 * owner-supplied evidence, and only after cross-record and
 * financial-invariant validation passes. For a FAILED_REVIEW the operation's
 * recorded, missing business audits are completed first (deduplicated against
 * existing audits) so a landed write never loses its Ledger event. The audit
 * payload must have been embedded; otherwise the operation is refused rather
 * than fabricating one. No business tab is rewritten.
 *
 * @param {string} operationId
 * @param {Object} options - { evidence_ref, reason, confirmed }
 */
function reconcileOperationByEvidence_(operationId, options) {
  requireOwner_();
  options = options || {};
  var id = operationTrim_(operationId);
  if (!OPERATION_ID_PATTERN_.test(id)) {
    return { success: false, errors: ['operation_id must be OP-#####.'], operation_id: id };
  }
  var evidenceRef = operationTrim_(options.evidence_ref);
  var reason = operationTrim_(options.reason);
  if (options.confirmed !== true) {
    return {
      success: false, operation_id: id,
      errors: ['Explicit confirmation is required to record reconciliation evidence.'],
    };
  }
  if (!evidenceRef || !reason) {
    return {
      success: false, operation_id: id,
      errors: ['An evidence reference and a reason are required to reconcile an operation.'],
    };
  }
  return withLock_(function () {
    var auditRows = operationSafeRows_('AuditLog');
    var index = operationControlIndex_(auditRows);
    var control = index[id];
    if (!control || !control.started) {
      return { success: false, operation_id: id, errors: ['Operation ' + id + ' was not found.'] };
    }
    if (control.committed || control.reconciled) {
      return { success: true, operation_id: id, already_resolved: true, errors: [] };
    }
    var classified = classifyTrackedOperation_(
      control.started,
      operationRecoveryData_(operationIntentTabs_(parseOperationIntent_(
        control.started.after_redacted
      ))),
      control.failed
    );
    // A landed business change whose audit is merely missing must not be
    // "reconciled with evidence" without first completing that business audit:
    // doing so would clear suppression and permanently lose the Ledger event.
    // The safe completion path is reconcileOperation_.
    if (classified.status === 'COMPLETE_AUDIT_PENDING') {
      return {
        success: false, operation_id: id, outcome: classified.status,
        classification: classified,
        errors: ['The business change is present but its audit is missing. ' +
          'Complete it with the safe reconcile action before recording evidence.'],
      };
    }
    if (classified.status === 'NOT_APPLIED' || classified.status === 'FAILED_NOT_APPLIED') {
      return {
        success: false, operation_id: id, outcome: classified.status,
        classification: classified,
        errors: ['No business change was saved. Use the safe reconcile action to ' +
          'mark the operation as not applied; no evidence reference is needed.'],
      };
    }
    if (classified.split) {
      return {
        success: false, operation_id: id, outcome: classified.status,
        classification: classified,
        errors: ['The operation is split between saved and unsaved records. An ' +
          'acknowledgement or evidence note cannot prove the records agree. ' +
          'Complete or undo the remaining writes through the normal action, then ' +
          'use the safe reconcile; evidence alone cannot restore eligibility.'],
      };
    }
    if (classified.status !== 'FAILED_REVIEW') {
      // CONFLICT/UNREADABLE: at least one affected record matches neither its
      // before- nor after-state, so record consistency cannot be established.
      // An arbitrary evidence note must never lift notification suppression.
      return {
        success: false, operation_id: id, outcome: classified.status,
        classification: classified,
        errors: ['The affected records are not in a verifiable state (' +
          classified.status + '). Repair or complete the operation before ' +
          'recording evidence; an evidence note alone cannot restore eligibility.'],
      };
    }
    var consistency = operationConsistencyReport_(operationIntentTabs_(
      parseOperationIntent_(control.started.after_redacted)
    ));
    if (!consistency.ok) {
      return {
        success: false, operation_id: id, outcome: classified.status,
        classification: classified, consistency: consistency,
        errors: [operationConsistencyRefusal_(consistency)],
      };
    }
    var intent = parseOperationIntent_(control.started.after_redacted) || {};
    if (intent.audit_embedded === false) {
      return {
        success: false, operation_id: id, outcome: classified.status,
        classification: classified, consistency: consistency,
        errors: ['The business change is present, but its audit payload was not ' +
          'recorded and cannot be reconstructed. Review the affected records; ' +
          'no business audit is fabricated.'],
      };
    }
    var actor = currentActor_();
    var now = new Date().toISOString();
    var entries = [];
    var planned = intent.audit || [];
    var originalAt = operationTrim_(intent.at) || operationTrim_(control.started.at);
    var auditsAdded = 0;
    for (var a = 0; a < planned.length; a++) {
      if (operationAuditAlreadyRecorded_(auditRows, planned[a])) {continue;}
      var businessEntry = buildAuditEntry_(
        planned[a].action, planned[a].entity_type, planned[a].entity_id,
        planned[a].before, planned[a].after,
        operationTrim_(planned[a].reason) + ' (recovered)', intent.actor
      );
      // Preserve the original operation time; only the reconciliation marker
      // uses the review time. Recovery never falsifies when it happened.
      if (originalAt) {businessEntry.at = originalAt;}
      entries.push(businessEntry);
      auditsAdded++;
    }
    entries.push(buildAuditEntry_(
      OPERATION_RECONCILED_, OPERATION_ENTITY_TYPE_, id, null,
      JSON.stringify({
        operation_id: id,
        classification: classified.status,
        // Record the per-write state that was verified, so the Ledger evidence
        // shows which records were established as consistent.
        writes: (classified.writes || []).map(function (write) {
          return { tab: write.tab, id: write.id, state: write.state };
        }),
        consistency: {
          checked: consistency.checked,
          missing_tabs: consistency.missing_tabs,
          issues: consistency.issues,
        },
        audits_added: auditsAdded,
        evidence_ref: operationRedactError_(evidenceRef).slice(0, 200),
        reason: operationRedactError_(reason).slice(0, 500),
        reconciled_by: actor,
        at: now,
      }),
      'Operation reconciled with owner-supplied evidence: ' + classified.status,
      actor
    ));
    appendAuditEntriesUnderLock_(entries);
    return {
      success: true, operation_id: id, outcome: 'RECONCILED_WITH_EVIDENCE',
      classification: classified.status, audits_added: auditsAdded,
      consistency: consistency, errors: [],
    };
  });
}

/**
 * Build the failure result returned to the caller of an interrupted mutation.
 * It classifies the persisted state (best effort) and never claims success.
 */
function trackedMutationFailureResult_(operationId, error, extra) {
  var classification = { status: 'UNKNOWN', states: [] };
  try {
    var index = operationControlIndex_(operationSafeRows_('AuditLog'));
    if (index[operationId] && index[operationId].started) {
      var startedIntent = parseOperationIntent_(index[operationId].started.after_redacted);
      classification = classifyTrackedOperation_(
        index[operationId].started,
        operationRecoveryData_(operationIntentTabs_(startedIntent))
      );
    }
  } catch (_e) {
    classification = { status: 'UNKNOWN', states: [] };
  }
  markTrackedOperationFailureUnderLock_(operationId, {
    classification: classification.status,
    message: error && error.message ? error.message : String(error),
    entity_states: classification.writes || classification.states || [],
  });
  var partial = classification.status !== 'NOT_APPLIED';
  var message = partial
    ? 'Some changes were saved, but the operation could not be completed. Review the affected record before retrying.'
    : 'The operation could not be completed; no changes were saved. You can try again.';
  var result = {
    success: false,
    partial: partial,
    recovery_required: true,
    operation_id: operationId,
    errors: [message],
  };
  for (var key in (extra || {})) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) {
      result[key] = extra[key];
    }
  }
  if (result.warnings === undefined) {result.warnings = [];}
  return result;
}
