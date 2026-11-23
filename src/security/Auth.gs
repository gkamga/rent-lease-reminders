/** Trailing underscore keeps helpers private to Apps Script (not RPC callable). */
function requireOwner_() {
  let properties;
  let activeEmail;
  let effectiveEmail;
  try {
    properties = PropertiesService.getScriptProperties().getProperties();
    activeEmail = Session.getActiveUser().getEmail().trim().toLowerCase();
    effectiveEmail = Session.getEffectiveUser().getEmail().trim().toLowerCase();
  } catch {
    throw new Error('Access denied.');
  }

  const admin = String(properties.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin)
      || !activeEmail || activeEmail !== admin || effectiveEmail !== admin) {
    throw new Error('Access denied.');
  }
  // The effective user alone never proves caller identity for execute-as-owner apps.
  return parseFoundationConfig_(properties);
}

/** Actor recorded on audit rows written by the web application. */
function currentActor_() {
  try {
    const email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    if (email) { return email; }
  } catch {
    // Fall through to the non-identifying marker.
  }
  return 'webapp';
}

/**
 * Owner gate for a time-driven trigger, which has an effective user but no
 * active user. This must never be used by a web RPC: it cannot prove caller
 * identity for an execute-as-owner deployment.
 */
function requireScheduledOwner_() {
  let properties;
  let effectiveEmail;
  try {
    properties = PropertiesService.getScriptProperties().getProperties();
    effectiveEmail = Session.getEffectiveUser().getEmail().trim().toLowerCase();
  } catch {
    throw new Error('Access denied.');
  }

  const admin = String(properties.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin)
      || !effectiveEmail || effectiveEmail !== admin) {
    throw new Error('Access denied.');
  }
  return parseFoundationConfig_(properties);
}
