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
 * The module only manages the trigger. It never sends a message, posts a fee,
 * writes workbook evidence or changes notification eligibility, idempotency or
 * financial calculations.
 */

var SCHEDULER_HANDLER_ = 'dailyDispatcher_';
var SCHEDULER_TIME_ZONE_ = 'America/New_York';
var SCHEDULER_HOUR_ = 9;
var SCHEDULER_APPROVED_ENVIRONMENTS_ = Object.freeze(['DEV']);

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
  var triggers;
  try {
    triggers = ScriptApp.getProjectTriggers() || [];
  } catch (error) {
    Logger.log('Scheduler trigger inspection failed: ' +
      (error && error.message ? error.message : 'unknown error'));
    throw new Error('Scheduler trigger inspection failed.');
  }
  var owned = [];
  for (var i = 0; i < triggers.length; i++) {
    var trigger = triggers[i];
    if (trigger && trigger.getHandlerFunction() === SCHEDULER_HANDLER_) {
      owned.push(trigger);
    }
  }
  return owned;
}

function isClockTrigger_(trigger) {
  try {
    return trigger.getEventType() === ScriptApp.EventType.CLOCK;
  } catch (_error) {
    return false;
  }
}

/**
 * Install exactly one daily time-driven trigger for the private dispatcher.
 *
 * Idempotent: an existing compatible trigger is reported and left unchanged.
 * An existing non-clock trigger for the same handler is a configuration
 * conflict and refuses the install. Unrelated triggers are never touched.
 */
function installDailyScheduler_() {
  requireSchedulerOwner_();
  var configuration = schedulerConfiguration_();

  if (typeof dailyDispatcher_ !== 'function') {
    throw new Error('Scheduler handler is unavailable.');
  }

  var existing = ownedSchedulerTriggers_();
  for (var i = 0; i < existing.length; i++) {
    if (!isClockTrigger_(existing[i])) {
      throw new Error('Scheduler configuration conflict.');
    }
  }
  if (existing.length > 0) {
    if (existing.length > 1) {
      Logger.log('Daily scheduler has duplicate triggers; no new trigger was created.');
    }
    Logger.log('Daily scheduler already installed; no change.');
    return {
      ok: true,
      installed: false,
      already_installed: true,
      handler: SCHEDULER_HANDLER_,
      timezone: configuration.timeZone,
      hour: SCHEDULER_HOUR_,
      trigger_count: existing.length,
    };
  }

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

  Logger.log('Daily scheduler installed: handler=' + SCHEDULER_HANDLER_ +
    ', timezone=' + configuration.timeZone + ', hour=' + SCHEDULER_HOUR_ + '.');
  return {
    ok: true,
    installed: true,
    already_installed: false,
    handler: SCHEDULER_HANDLER_,
    timezone: configuration.timeZone,
    hour: SCHEDULER_HOUR_,
    trigger_id: trigger && typeof trigger.getUniqueId === 'function'
      ? String(trigger.getUniqueId()) : '',
  };
}

/**
 * Remove only the application's own `dailyDispatcher_` triggers. Removal is
 * always safe to retry and never deletes a trigger that belongs to another
 * handler. It requires the strict owner gate, but not the install-only
 * environment allowlist, so an accidental trigger can always be deactivated.
 */
function removeDailyScheduler_() {
  requireOwner_();
  var existing = ownedSchedulerTriggers_();
  var removed = 0;
  for (var i = 0; i < existing.length; i++) {
    try {
      ScriptApp.deleteTrigger(existing[i]);
      removed++;
    } catch (error) {
      Logger.log('Daily scheduler removal failed: ' +
        (error && error.message ? error.message : 'unknown error'));
      throw new Error('Scheduler removal failed.');
    }
  }
  Logger.log('Daily scheduler removal complete: removed=' + removed + '.');
  return {
    ok: true,
    removed: removed,
    already_absent: removed === 0,
    handler: SCHEDULER_HANDLER_,
  };
}
