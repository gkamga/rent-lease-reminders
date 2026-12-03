/**
 * INC-06 I6-09: owner-only daily scheduler management.
 *
 * This is the only application module permitted to reference ScriptApp. Both
 * entry points are private (trailing underscore): they are absent from
 * google.script.run and from the Apps Script editor's Run menu. A trigger must
 * therefore be installed by an owner-authorized administrative invocation
 * (for example an API executable run by the owner), never by a web RPC, a
 * deployment, a startup hook or a page load.
 *
 * Production commissioning Stage 2 charter amendment (owner-authorized): the
 * installer persists exactly two pieces of durable workbook evidence in the
 * existing AuditLog, under the script lock:
 *
 *   SCHEDULER_ACTIVATED   - the explicit activation boundary (first expected
 *                           scheduled execution date) for a newly installed
 *                           trigger.
 *   SCHEDULER_DEACTIVATED - the effective end of an intentionally disabled
 *                           interval when the application's trigger is removed.
 *
 * Trigger creation/deletion and the AuditLog append are separate operations and
 * are not atomic. The code therefore compensates on failure, retries safely,
 * and the read side fails closed with a review-required activation state when
 * the trigger and the evidence disagree. The module never sends a message,
 * posts a fee, changes notification eligibility, idempotency or financial
 * calculations, and writes no business data.
 */

var SCHEDULER_HANDLER_ = 'dispatchScheduledChannels_';
var SCHEDULER_TIME_ZONE_ = 'America/New_York';
var SCHEDULER_HOUR_ = 9;
var SCHEDULER_APPROVED_ENVIRONMENTS_ = Object.freeze(['DEV']);

var SCHEDULER_ENTITY_TYPE_ = 'SCHEDULER';
var SCHEDULER_ENTITY_ID_ = 'DAILY';
var SCHEDULER_ACTIVATED_ = 'SCHEDULER_ACTIVATED';
var SCHEDULER_DEACTIVATED_ = 'SCHEDULER_DEACTIVATED';
var SCHEDULER_EVIDENCE_VERSION_ = 1;

function schedulerText_(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

/** Activation states returned by schedulerActivationState_. */
var SCHEDULER_STATE_ACTIVE_ = 'ACTIVE';
var SCHEDULER_STATE_DEACTIVATED_ = 'DEACTIVATED';
var SCHEDULER_STATE_NOT_ACTIVATED_ = 'NOT_ACTIVATED';
var SCHEDULER_STATE_ACTIVATION_UNKNOWN_ = 'ACTIVATION_UNKNOWN';
var SCHEDULER_STATE_EVIDENCE_MISMATCH_ = 'EVIDENCE_MISMATCH';
var SCHEDULER_STATE_CONFLICT_ = 'SCHEDULER_CONFLICT';
var SCHEDULER_STATE_INCONSISTENT_ = 'INCONSISTENT';
var SCHEDULER_STATE_UNVERIFIABLE_ = 'ACTIVATION_UNVERIFIABLE';

/**
 * The installer is an administrative path: it requires the strict
 * active-and-effective owner identity and an approved environment. It never
 * uses the effective-user-only gate that a time-driven trigger needs.
 */
function requireSchedulerOwner_() {
  var config = requireOwner_();
  if (SCHEDULER_APPROVED_ENVIRONMENTS_.indexOf(config.environment) === -1) {
    throw new Error('Scheduler management is not approved in this environment.');
  }
  return config;
}

/**
 * Validate the same safety settings the dry-run engine validates, and require
 * the configured property time zone to equal the approved scheduler zone.
 * Any live-delivery, auto-post, malformed dry-run or unexpected-zone setting
 * refuses installation; nothing is created when this throws.
 */
function schedulerConfiguration_() {
  var settingsRows = safeGetRows_('Settings');
  var sources = notificationTimezoneSources_({ Settings: settingsRows });
  var settings = buildNotificationSettings_(settingsRows, sources.properties);
  if (!settings.ok) {
    throw new Error('Scheduler configuration conflict.');
  }
  if (!isValidTimeZone_(sources.timeZone) || sources.timeZone !== SCHEDULER_TIME_ZONE_) {
    throw new Error('Scheduler configuration conflict.');
  }
  return { timeZone: sources.timeZone };
}

/** Every project trigger that uses the application's own handler name. */
function ownedSchedulerTriggers_() {
  try {
    var triggers = ScriptApp.getProjectTriggers() || [];
    var owned = [];
    for (var i = 0; i < triggers.length; i++) {
      var trigger = triggers[i];
      if (trigger && trigger.getHandlerFunction() === SCHEDULER_HANDLER_) {
        owned.push(trigger);
      }
    }
    return owned;
  } catch (error) {
    Logger.log('Scheduler trigger inspection failed: ' +
      (error && error.message ? error.message : 'unknown error'));
    throw new Error('Scheduler trigger inspection failed.');
  }
}

function isClockTrigger_(trigger) {
  try {
    return trigger.getEventType() === ScriptApp.EventType.CLOCK;
  } catch (_error) {
    return false;
  }
}

function schedulerTriggerId_(trigger) {
  try {
    return trigger && typeof trigger.getUniqueId === 'function'
      ? String(trigger.getUniqueId() || '') : '';
  } catch (_error) {
    return '';
  }
}

/**
 * Read-only scheduler installation state for health reporting. It never
 * installs, removes, enables or modifies a trigger. When ScriptApp is absent
 * (for example a Node test runtime) or inspection fails, it reports not
 * installed rather than guessing.
 */
function schedulerInstallationState_() {
  var state = {
    available: typeof ScriptApp !== 'undefined',
    installed: false,
    compatible: false,
    conflict: false,
    handler: SCHEDULER_HANDLER_,
    trigger_count: 0,
    trigger_id: '',
    inspection_failed: false,
  };
  if (!state.available) { return state; }
  var triggers;
  try {
    triggers = ScriptApp.getProjectTriggers() || [];
  } catch (_error) {
    // Inspection failure is not evidence that no trigger exists. The read side
    // must treat it as unverifiable and keep live dispatch blocked.
    state.inspection_failed = true;
    return state;
  }
  var owned = [];
  try {
    for (var i = 0; i < triggers.length; i++) {
      var trigger = triggers[i];
      if (trigger && trigger.getHandlerFunction() === SCHEDULER_HANDLER_) {
        owned.push(trigger);
      }
    }
  } catch (_inspectionError) {
    state.inspection_failed = true;
    return state;
  }
  state.trigger_count = owned.length;
  state.installed = owned.length > 0;
  state.compatible = owned.length === 1 && isClockTrigger_(owned[0]);
  state.conflict = owned.length > 1 || (owned.length === 1 && !state.compatible);
  if (owned.length === 1) {state.trigger_id = schedulerTriggerId_(owned[0]);}
  return state;
}

// ---------------------------------------------------------------------------
// Activation boundary evidence
// ---------------------------------------------------------------------------

/**
 * Local calendar hour (0-23) for an instant in the approved scheduler zone.
 * Used only to decide whether today's execution window is still ahead.
 */
function schedulerLocalHour_(date, timeZone) {
  try {
    if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone, hour: '2-digit', hourCycle: 'h23',
      }).formatToParts(date);
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'hour') {
          var hour = parseInt(parts[i].value, 10);
          if (isFinite(hour)) {return hour % 24;}
        }
      }
    }
  } catch (_error) {
    // Fall through to the Apps Script formatter.
  }
  try {
    if (typeof Utilities !== 'undefined' && Utilities && Utilities.formatDate) {
      var formatted = Utilities.formatDate(date, timeZone, 'H');
      var parsed = parseInt(formatted, 10);
      if (isFinite(parsed)) {return parsed % 24;}
    }
  } catch (_e2) {
    // Fall through to UTC components.
  }
  return date.getUTCHours();
}

/**
 * The first calendar date on which the daily trigger is expected to execute
 * at or after `now`. The trigger runs once per day in the approved execution
 * window (SCHEDULER_HOUR_). If the window has already started or passed in the
 * scheduler time zone, the first expected date is tomorrow; otherwise it is
 * today. Pure in its inputs so activation evidence is deterministic and
 * testable.
 */
function schedulerNextExpectedDate_(now, timeZone) {
  var instant = now instanceof Date ? now : new Date(now);
  if (isNaN(instant.getTime())) {instant = new Date();}
  var zone = isValidTimeZone_(timeZone) ? timeZone : SCHEDULER_TIME_ZONE_;
  var today = localDateString_(instant, zone);
  if (!isValidDateOnly_(today)) {
    today = localDateString_(instant, 'UTC');
  }
  if (!isValidDateOnly_(today)) {return '';}
  return schedulerLocalHour_(instant, zone) < SCHEDULER_HOUR_
    ? today : addDaysToDateOnly_(today, 1);
}

/**
 * Strict AuditLog read used by the installer before it changes trigger state.
 * A missing AuditLog tab is an empty journal; an unavailable workbook throws so
 * installation cannot claim success without durable evidence.
 */
function schedulerEvidenceAuditRows_() {
  if (!getSheetByName_('AuditLog')) {return [];}
  return getRows_('AuditLog') || [];
}

function schedulerParseEvidence_(value) {
  try {
    var parsed = JSON.parse(String(value || ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

/** Durable activation/deactivation events, oldest first. */
function schedulerActivationEvents_(auditRows) {
  var events = [];
  for (var i = 0; i < (auditRows || []).length; i++) {
    var row = auditRows[i];
    if (schedulerText_(row.entity_type) !== SCHEDULER_ENTITY_TYPE_) {continue;}
    var action = schedulerText_(row.action);
    if (action !== SCHEDULER_ACTIVATED_ && action !== SCHEDULER_DEACTIVATED_) {continue;}
    var at = normalizeTimestampValue_(row.at);
    var parsedMs = Date.parse(at);
    var atValid = !isNaN(parsedMs);
    events.push({
      action: action,
      at: at,
      at_valid: atValid,
      ms: atValid ? parsedMs : 0,
      audit_id: schedulerText_(row.audit_id),
      payload: schedulerParseEvidence_(row.after_redacted),
    });
  }
  events.sort(function (left, right) {
    if (left.ms !== right.ms) {return left.ms - right.ms;}
    return left.audit_id < right.audit_id ? -1 : (left.audit_id > right.audit_id ? 1 : 0);
  });
  return events;
}

function schedulerActivationIssue_(code, message, extra) {
  var issue = { code: code, message: message };
  for (var key in (extra || {})) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) {issue[key] = extra[key];}
  }
  return issue;
}

/**
 * Pure activation-boundary resolver.
 *
 * Inputs are the AuditLog control rows and the read-only trigger installation
 * state. It returns the explicit boundary, the active/disabled intervals, and
 * a fail-closed state. RunLog rows are never used as the activation boundary.
 *
 * States:
 *   ACTIVE              one compatible trigger and one matching open interval
 *   DEACTIVATED         no trigger and the last activation interval was closed
 *   NOT_ACTIVATED       no trigger and no activation evidence
 *   ACTIVATION_UNKNOWN  a trigger is installed but no activation boundary exists
 *   EVIDENCE_MISMATCH   trigger and evidence disagree (missing trigger, closed
 *                       evidence with an installed trigger, trigger-id mismatch)
 *   SCHEDULER_CONFLICT  duplicate or non-clock triggers
 *   INCONSISTENT        duplicate activation, orphan deactivation or malformed
 *                       evidence
 *   ACTIVATION_UNVERIFIABLE  ScriptApp is unavailable, so the state cannot be
 *                       verified
 *
 * review_required is true for every state that cannot prove a safe activation
 * boundary. dispatch_blocked is true for every state other than ACTIVE; the
 * live dispatch guard permits LIVE delivery only from ACTIVE. Nothing is ever
 * replayed or repaired automatically.
 */
function schedulerActivationState_(auditRows, installation) {
  installation = installation || {};
  var available = installation.available === true;
  var events = schedulerActivationEvents_(auditRows);
  var intervals = [];
  var issues = [];
  var open = null;
  var latestEvent = null;

  for (var i = 0; i < events.length; i++) {
    var event = events[i];
    latestEvent = event;
    var payload = event.payload;
    if (!event.at_valid) {
      issues.push(schedulerActivationIssue_('INVALID_EVIDENCE_TIMESTAMP',
        'Scheduler activation evidence has no valid timestamp.',
        { audit_id: event.audit_id }));
    }
    if (!payload || payload.v !== SCHEDULER_EVIDENCE_VERSION_) {
      issues.push(schedulerActivationIssue_('MALFORMED_EVIDENCE',
        'Scheduler activation evidence is unreadable.', { audit_id: event.audit_id }));
      continue;
    }
    if (schedulerText_(payload.handler) !== SCHEDULER_HANDLER_) {
      issues.push(schedulerActivationIssue_('EVIDENCE_HANDLER_MISMATCH',
        'Scheduler activation evidence names a different handler.', { audit_id: event.audit_id }));
      continue;
    }
    if (schedulerText_(payload.time_zone) !== SCHEDULER_TIME_ZONE_ ||
        parseInt(payload.hour, 10) !== SCHEDULER_HOUR_) {
      issues.push(schedulerActivationIssue_('EVIDENCE_CONFIG_MISMATCH',
        'Scheduler activation evidence does not match the approved execution window.',
        { audit_id: event.audit_id }));
    }

    if (event.action === SCHEDULER_ACTIVATED_) {
      if (!schedulerText_(payload.trigger_id)) {
        issues.push(schedulerActivationIssue_('MISSING_TRIGGER_ID',
          'Scheduler activation evidence has no trigger identifier.',
          { audit_id: event.audit_id }));
      }
      var firstExpected = normalizeDateOnlyValue_(payload.first_expected_date);
      if (!isValidDateOnly_(firstExpected)) {
        issues.push(schedulerActivationIssue_('INVALID_ACTIVATION_DATE',
          'Scheduler activation evidence has no valid first expected date.',
          { audit_id: event.audit_id }));
        continue;
      }
      if (open) {
        issues.push(schedulerActivationIssue_('DUPLICATE_ACTIVATION',
          'A second activation was recorded without an intervening deactivation.',
          { audit_id: event.audit_id }));
        continue;
      }
      if (intervals.length > 0) {
        var previous = intervals[intervals.length - 1];
        if (previous.end && compareDateOnly_(firstExpected, previous.end) < 0) {
          issues.push(schedulerActivationIssue_('OVERLAPPING_ACTIVATION_INTERVAL',
            'A new activation starts before the previous disabled interval ends.',
            { audit_id: event.audit_id }));
        }
      }
      open = {
        start: firstExpected,
        end: '',
        trigger_id: schedulerText_(payload.trigger_id),
        activated_at: event.at,
        deactivated_at: '',
      };
      intervals.push(open);
      continue;
    }

    if (!open) {
      issues.push(schedulerActivationIssue_('ORPHAN_DEACTIVATION',
        'A deactivation was recorded without an open activation.',
        { audit_id: event.audit_id }));
      continue;
    }
    var end = normalizeDateOnlyValue_(payload.effective_date);
    if (!isValidDateOnly_(end) || compareDateOnly_(end, open.start) < 0) {
      issues.push(schedulerActivationIssue_('INVALID_DEACTIVATION_DATE',
        'Scheduler deactivation evidence has no valid effective date.',
        { audit_id: event.audit_id }));
      continue;
    }
    open.end = end;
    open.deactivated_at = event.at;
    open = null;
  }

  var hasOpen = false;
  for (var o = 0; o < intervals.length; o++) {
    if (!intervals[o].end) {hasOpen = true;}
  }

  var state;
  if (installation.inspection_failed) {
    // The trigger list could not be read, so neither "installed" nor "not
    // installed" can be proven. Fail closed even when evidence exists.
    state = SCHEDULER_STATE_UNVERIFIABLE_;
  } else if (!available) {
    state = events.length === 0
      ? SCHEDULER_STATE_NOT_ACTIVATED_ : SCHEDULER_STATE_UNVERIFIABLE_;
  } else if (installation.conflict) {
    state = SCHEDULER_STATE_CONFLICT_;
  } else if (installation.installed) {
    if (events.length === 0) {
      state = SCHEDULER_STATE_ACTIVATION_UNKNOWN_;
    } else if (issues.length > 0) {
      state = SCHEDULER_STATE_INCONSISTENT_;
    } else if (!hasOpen) {
      state = SCHEDULER_STATE_EVIDENCE_MISMATCH_;
    } else {
      var openInterval = null;
      for (var p = 0; p < intervals.length; p++) {
        if (!intervals[p].end) {openInterval = intervals[p];}
      }
      var currentTriggerId = schedulerText_(installation.trigger_id);
      if (!currentTriggerId) {
        // A compatible trigger is installed but its identifier cannot be read.
        // The evidence cannot be tied to this trigger, so fail closed rather
        // than adopting it silently.
        issues.push(schedulerActivationIssue_('UNREADABLE_TRIGGER_ID',
          'The installed trigger identifier could not be read.'));
        state = SCHEDULER_STATE_EVIDENCE_MISMATCH_;
      } else if (openInterval && openInterval.trigger_id &&
          openInterval.trigger_id !== currentTriggerId) {
        issues.push(schedulerActivationIssue_('TRIGGER_ID_MISMATCH',
          'The installed trigger does not match the activation evidence.'));
        state = SCHEDULER_STATE_EVIDENCE_MISMATCH_;
      } else {
        state = SCHEDULER_STATE_ACTIVE_;
      }
    }
  } else if (events.length === 0) {
    state = SCHEDULER_STATE_NOT_ACTIVATED_;
  } else if (hasOpen) {
    state = SCHEDULER_STATE_EVIDENCE_MISMATCH_;
  } else {
    state = issues.length > 0 ? SCHEDULER_STATE_INCONSISTENT_ : SCHEDULER_STATE_DEACTIVATED_;
  }

  var reviewRequired = [
    SCHEDULER_STATE_ACTIVATION_UNKNOWN_, SCHEDULER_STATE_EVIDENCE_MISMATCH_,
    SCHEDULER_STATE_CONFLICT_, SCHEDULER_STATE_INCONSISTENT_,
    SCHEDULER_STATE_UNVERIFIABLE_,
  ].indexOf(state) !== -1;
  var settled = state === SCHEDULER_STATE_ACTIVE_ || state === SCHEDULER_STATE_DEACTIVATED_;
  var activationDate = intervals.length > 0 ? intervals[0].start : '';

  return {
    state: state,
    review_required: reviewRequired,
    // Live dispatch is permitted only from a proven ACTIVE state. A deactivated
    // or not-activated scheduler still cannot dispatch LIVE.
    dispatch_blocked: state !== SCHEDULER_STATE_ACTIVE_,
    assessment_available: settled && intervals.length > 0 && issues.length === 0,
    activation_date: activationDate,
    intervals: intervals,
    has_open_interval: hasOpen,
    issues: issues,
    evidence_count: events.length,
    latest_event: latestEvent
      ? { action: latestEvent.action, at: latestEvent.at }
      : null,
  };
}

/** True when a date falls inside any active scheduler interval. */
function isDateInSchedulerActiveInterval_(intervals, date) {
  var day = normalizeDateOnlyValue_(date);
  if (!isValidDateOnly_(day)) {return false;}
  for (var i = 0; i < (intervals || []).length; i++) {
    var interval = intervals[i];
    if (!isValidDateOnly_(interval.start)) {continue;}
    if (compareDateOnly_(day, interval.start) < 0) {continue;}
    if (!interval.end || compareDateOnly_(day, interval.end) < 0) {return true;}
  }
  return false;
}

/**
 * Append one scheduler evidence row under the script lock. The row time is
 * pinned to the event time so ordering and the recorded boundary agree.
 */
function schedulerAppendEvidence_(action, payload) {
  var entry = buildAuditEntry_(
    action, SCHEDULER_ENTITY_TYPE_, SCHEDULER_ENTITY_ID_, null,
    JSON.stringify(payload),
    action === SCHEDULER_ACTIVATED_
      ? 'Daily scheduler activated'
      : 'Daily scheduler deactivated',
    currentActor_()
  );
  if (payload.activated_at) {entry.at = payload.activated_at;}
  else if (payload.deactivated_at) {entry.at = payload.deactivated_at;}
  withLock_(function () {
    appendAuditEntriesUnderLock_([entry]);
  });
  return entry;
}

function schedulerActivationPayload_(triggerId, firstExpected, nowIso, environment) {
  return {
    v: SCHEDULER_EVIDENCE_VERSION_,
    event: 'ACTIVATED',
    handler: SCHEDULER_HANDLER_,
    trigger_id: triggerId || '',
    time_zone: SCHEDULER_TIME_ZONE_,
    hour: SCHEDULER_HOUR_,
    first_expected_date: firstExpected,
    activated_at: nowIso,
    environment: environment || '',
  };
}

function schedulerDeactivationPayload_(triggerId, effectiveDate, nowIso, removed, environment) {
  return {
    v: SCHEDULER_EVIDENCE_VERSION_,
    event: 'DEACTIVATED',
    handler: SCHEDULER_HANDLER_,
    trigger_id: triggerId || '',
    time_zone: SCHEDULER_TIME_ZONE_,
    hour: SCHEDULER_HOUR_,
    effective_date: effectiveDate,
    deactivated_at: nowIso,
    removed_triggers: removed,
    environment: environment || '',
  };
}

function schedulerActivationErrorMessage_(activation) {
  if (activation.state === SCHEDULER_STATE_ACTIVATION_UNKNOWN_) {
    return 'A scheduler trigger is installed but no activation boundary was recorded. ' +
      'Review or remove the trigger before installing again.';
  }
  if (activation.state === SCHEDULER_STATE_EVIDENCE_MISMATCH_) {
    return 'The scheduler trigger and its activation evidence disagree. ' +
      'Remove the application trigger, then install again to establish a new boundary.';
  }
  if (activation.state === SCHEDULER_STATE_INCONSISTENT_ ||
      activation.state === SCHEDULER_STATE_CONFLICT_ ||
      activation.state === SCHEDULER_STATE_UNVERIFIABLE_) {
    return 'The scheduler activation state requires owner review (' + activation.state + ').';
  }
  return 'The scheduler activation state is ' + activation.state + '.';
}

// ---------------------------------------------------------------------------
// Install / remove
// ---------------------------------------------------------------------------

/**
 * Install exactly one daily time-driven trigger for the private dispatcher and
 * record the explicit activation boundary.
 *
 * Idempotent: an existing compatible trigger with matching activation evidence
 * is reported and left unchanged. An existing non-clock trigger for the same
 * handler is a configuration conflict and refuses the install. An installed
 * trigger without evidence is not silently adopted; it reports review-required
 * so a missed first execution cannot be hidden. Unrelated triggers are never
 * touched.
 */
function installDailyScheduler_() {
  var config = requireSchedulerOwner_();
  var configuration = schedulerConfiguration_();

  if (typeof dispatchScheduledChannels_ !== 'function') {
    throw new Error('Scheduler handler is unavailable.');
  }

  var existing = ownedSchedulerTriggers_();
  for (var i = 0; i < existing.length; i++) {
    if (!isClockTrigger_(existing[i])) {
      throw new Error('Scheduler configuration conflict.');
    }
  }

  // Strict read: if durable evidence cannot be read, nothing is changed.
  var auditRows;
  try {
    auditRows = schedulerEvidenceAuditRows_();
  } catch (_readError) {
    throw new Error('Scheduler installation failed: activation evidence could not be read.');
  }
  var installation = schedulerInstallationState_();
  var activation = schedulerActivationState_(auditRows, installation);

  if (existing.length > 0) {
    if (activation.state === SCHEDULER_STATE_ACTIVE_) {
      Logger.log('Daily scheduler already installed with activation evidence; no change.');
      return {
        ok: true,
        installed: false,
        already_installed: true,
        handler: SCHEDULER_HANDLER_,
        timezone: configuration.timeZone,
        hour: SCHEDULER_HOUR_,
        trigger_count: existing.length,
        trigger_id: installation.trigger_id,
        activation_state: activation.state,
        first_expected_date: activation.activation_date,
      };
    }
    return {
      ok: false,
      installed: true,
      already_installed: false,
      handler: SCHEDULER_HANDLER_,
      trigger_count: existing.length,
      trigger_id: installation.trigger_id,
      activation_state: activation.state,
      review_required: true,
      errors: [schedulerActivationErrorMessage_(activation)],
    };
  }

  if (activation.state === SCHEDULER_STATE_EVIDENCE_MISMATCH_ ||
      activation.state === SCHEDULER_STATE_INCONSISTENT_ ||
      activation.state === SCHEDULER_STATE_CONFLICT_ ||
      activation.state === SCHEDULER_STATE_UNVERIFIABLE_) {
    return {
      ok: false,
      installed: false,
      already_installed: false,
      handler: SCHEDULER_HANDLER_,
      activation_state: activation.state,
      review_required: true,
      errors: [schedulerActivationErrorMessage_(activation)],
    };
  }

  var now = new Date();
  var nowIso = now.toISOString();
  var firstExpected = schedulerNextExpectedDate_(now, configuration.timeZone);

  var trigger;
  try {
    trigger = ScriptApp.newTrigger(SCHEDULER_HANDLER_)
      .timeBased()
      .everyDays(1)
      .atHour(SCHEDULER_HOUR_)
      .inTimezone(configuration.timeZone)
      .create();
  } catch (error) {
    Logger.log('Daily scheduler installation failed: ' +
      (error && error.message ? error.message : 'unknown error'));
    throw new Error('Scheduler installation failed.');
  }

  var triggerId = schedulerTriggerId_(trigger);
  try {
    schedulerAppendEvidence_(
      SCHEDULER_ACTIVATED_,
      schedulerActivationPayload_(triggerId, firstExpected, nowIso, config.environment)
    );
  } catch (error) {
    // The trigger and the AuditLog append are not atomic. Compensate so a
    // trigger is not left installed without a recorded activation boundary.
    var compensated = false;
    try {
      ScriptApp.deleteTrigger(trigger);
      compensated = true;
    } catch (_deleteError) {
      compensated = false;
    }
    Logger.log('Daily scheduler activation evidence could not be recorded: ' +
      (error && error.message ? error.message : 'unknown error'));
    if (compensated) {
      throw new Error('Scheduler installation failed: activation evidence could not be ' +
        'recorded; the new trigger was removed.');
    }
    throw new Error('Scheduler installation failed: activation evidence could not be ' +
      'recorded and the new trigger could not be removed; the activation state is ' +
      'review-required and live dispatch is blocked.');
  }

  Logger.log('Daily scheduler installed: handler=' + SCHEDULER_HANDLER_ +
    ', timezone=' + configuration.timeZone + ', hour=' + SCHEDULER_HOUR_ +
    ', first expected=' + firstExpected + '.');
  return {
    ok: true,
    installed: true,
    already_installed: false,
    handler: SCHEDULER_HANDLER_,
    timezone: configuration.timeZone,
    hour: SCHEDULER_HOUR_,
    trigger_id: triggerId,
    activation_state: SCHEDULER_STATE_ACTIVE_,
    first_expected_date: firstExpected,
  };
}

/**
 * Remove only the application's own scheduler triggers for
 * `dispatchScheduledChannels_` and close the activation interval. Removal is
 * always safe to retry and never deletes a trigger that belongs to another
 * handler. It requires the strict owner gate, but not the install-only
 * environment allowlist, so an accidental trigger can always be deactivated.
 *
 * If trigger deletion succeeds but the deactivation evidence cannot be
 * written, the call fails and can be retried; the retry records the interval
 * end even when no trigger remains.
 */
function removeDailyScheduler_() {
  var config = requireOwner_();
  var existing = ownedSchedulerTriggers_();
  var removed = 0;
  var failures = 0;

  for (var i = 0; i < existing.length; i++) {
    try {
      ScriptApp.deleteTrigger(existing[i]);
      removed++;
    } catch (error) {
      failures++;
      Logger.log('Daily scheduler removal failed for one trigger: ' +
        (error && error.message ? error.message : 'unknown error'));
    }
  }

  var auditRows = null;
  var readFailed = false;
  try {
    auditRows = schedulerEvidenceAuditRows_();
  } catch (error) {
    readFailed = true;
    Logger.log('Daily scheduler evidence read failed after removal: ' +
      (error && error.message ? error.message : 'unknown error'));
  }

  var activation = auditRows
    ? schedulerActivationState_(auditRows, {
      available: true,
      installed: failures > 0,
      compatible: failures === 0 && existing.length - removed <= 1,
      conflict: existing.length - removed > 1,
      trigger_id: '',
    })
    : null;

  if (failures > 0) {
    throw new Error('Scheduler removal failed: ' + removed + ' removed, ' +
      failures + ' could not be removed. The activation state remains active.');
  }
  if (readFailed) {
    throw new Error('Scheduler trigger(s) removed, but deactivation evidence could not ' +
      'be read or recorded. Retry the removal to close the activation interval.');
  }

  var openInterval = null;
  if (activation) {
    for (var p = 0; p < activation.intervals.length; p++) {
      if (!activation.intervals[p].end) {openInterval = activation.intervals[p];}
    }
  }

  if (openInterval) {
    var now = new Date();
    var nowIso = now.toISOString();
    try {
      schedulerAppendEvidence_(
        SCHEDULER_DEACTIVATED_,
        schedulerDeactivationPayload_(
          openInterval.trigger_id, schedulerNextExpectedDate_(now, SCHEDULER_TIME_ZONE_),
          nowIso, removed, config.environment
        )
      );
    } catch (error) {
      Logger.log('Daily scheduler deactivation evidence could not be recorded: ' +
        (error && error.message ? error.message : 'unknown error'));
      throw new Error('Scheduler trigger(s) removed, but deactivation evidence could not ' +
        'be recorded. Retry the removal to close the activation interval.');
    }
  }

  // Re-resolve the persisted state after the deactivation append. Removal can
  // succeed while the evidence remains review-required (for example a
  // duplicate activation that cannot be repaired automatically), and the
  // result must report that state rather than imply a settled deactivation.
  var finalActivation = null;
  var finalReadFailed = false;
  try {
    finalActivation = schedulerActivationState_(schedulerEvidenceAuditRows_(), {
      available: true,
      installed: false,
      compatible: true,
      conflict: false,
      trigger_id: '',
    });
  } catch (_finalReadError) {
    finalReadFailed = true;
  }
  var finalState = finalActivation
    ? finalActivation.state
    : (openInterval ? SCHEDULER_STATE_DEACTIVATED_
      : (activation ? activation.state : SCHEDULER_STATE_DEACTIVATED_));
  var warnings = [];
  if (finalReadFailed) {
    warnings.push('The deactivation was recorded but the final activation state could not be re-verified.');
  } else if (finalActivation && finalActivation.review_required) {
    warnings.push('The scheduler is no longer installed, but the activation evidence still requires review (' +
      finalActivation.state + ').');
  }

  Logger.log('Daily scheduler removal complete: removed=' + removed +
    ', activation_state=' + finalState + '.');
  return {
    ok: true,
    removed: removed,
    already_absent: removed === 0,
    handler: SCHEDULER_HANDLER_,
    activation_state: finalState,
    review_required: !!(finalActivation && finalActivation.review_required),
    warnings: warnings,
  };
}
