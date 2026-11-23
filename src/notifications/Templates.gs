/**
 * INC-06 approved-template selection and allowlisted rendering.
 *
 * Template text is never executed. Only an exact {{placeholder}} whose name is
 * on the allowlist is substituted; an unknown or malformed token suppresses the
 * channel instead of leaving copy that an owner might mistake for final text.
 */

var NOTIFICATION_PLACEHOLDERS_ = [
  'tenant_name', 'property_unit', 'rent_period', 'due_date', 'monthly_rent',
  'unpaid_rent', 'unpaid_fee', 'late_fee', 'period_balance', 'prior_balance',
  'total_due', 'as_of_date', 'lease_end_date', 'lease_end', 'contact_details',
  'business_name',
];

var NOTIFICATION_TEMPLATE_MAX_BODY_ = 4000;
var NOTIFICATION_TEMPLATE_SUBJECT_MAX_ = 200;
var NOTIFICATION_SMS_SEGMENT_LENGTH_ = 160;

function isTemplateActive_(template) {
  return !!(template && (template.active === true || template.active === 'True'));
}

/**
 * Select the single active template for a notice type and channel.
 * Fails closed when none exists, several exist, or approval is not recorded.
 */
function selectNotificationTemplate_(templates, noticeType, channel) {
  var matches = [];
  for (var i = 0; i < (templates || []).length; i++) {
    var template = templates[i];
    if (!template || !isTemplateActive_(template)) {continue;}
    if (String(template.notice_type || '').trim() !== noticeType) {continue;}
    if (String(template.channel || '').trim().toUpperCase() !== channel) {continue;}
    matches.push(template);
  }

  if (matches.length === 0) {
    return { ok: false, reasonCode: 'TEMPLATE_MISSING', template: null };
  }
  if (matches.length > 1) {
    return { ok: false, reasonCode: 'TEMPLATE_CONFLICT', template: null, matches: matches };
  }
  var selected = matches[0];
  if (!String(selected.approved_by || '').trim()) {
    return { ok: false, reasonCode: 'TEMPLATE_NOT_APPROVED', template: selected };
  }
  return { ok: true, reasonCode: '', template: selected };
}

/** Return every {{token}} in a body, or null when braces are malformed. */
function parseTemplatePlaceholders_(text) {
  var source = text === undefined || text === null ? '' : String(text);
  var tokens = [];
  var lastIndex = 0;
  var pattern = /\{\{([^{}]*)\}\}/g;
  var match;
  while ((match = pattern.exec(source)) !== null) {
    var between = source.slice(lastIndex, match.index);
    if (between.indexOf('{{') !== -1 || between.indexOf('}}') !== -1) {return null;}
    tokens.push(match[1].trim());
    lastIndex = pattern.lastIndex;
  }
  var tail = source.slice(lastIndex);
  if (tail.indexOf('{{') !== -1 || tail.indexOf('}}') !== -1) {return null;}
  return tokens;
}

function notificationPlaceholderSet_() {
  var set = {};
  for (var i = 0; i < NOTIFICATION_PLACEHOLDERS_.length; i++) {
    set[NOTIFICATION_PLACEHOLDERS_[i]] = true;
  }
  return set;
}

function smsSegmentation_(body) {
  var length = String(body || '').length;
  return {
    length: length,
    segments: length === 0 ? 0 : Math.ceil(length / NOTIFICATION_SMS_SEGMENT_LENGTH_),
    exceeds_single_segment: length > NOTIFICATION_SMS_SEGMENT_LENGTH_,
  };
}

/**
 * Render a selected template with an allowlisted value map.
 * Returns {ok, subject, body, warnings} or {ok:false, reasonCode, detail}.
 */
function renderNotificationTemplate_(template, values) {
  values = values || {};
  var allowlist = notificationPlaceholderSet_();
  var sources = {
    subject: template && template.subject !== undefined ? String(template.subject) : '',
    body: template && template.body !== undefined ? String(template.body) : '',
  };

  var fields = ['subject', 'body'];
  for (var f = 0; f < fields.length; f++) {
    var field = fields[f];
    var tokens = parseTemplatePlaceholders_(sources[field]);
    if (tokens === null) {
      return {
        ok: false, reasonCode: 'TEMPLATE_INVALID',
        detail: 'Template ' + field + ' contains malformed placeholder braces.',
      };
    }
    for (var t = 0; t < tokens.length; t++) {
      if (!allowlist[tokens[t]]) {
        return {
          ok: false, reasonCode: 'TEMPLATE_INVALID',
          detail: 'Template ' + field + ' contains an unapproved placeholder: ' + tokens[t],
        };
      }
    }
    if (sources[field].length > NOTIFICATION_TEMPLATE_MAX_BODY_) {
      return {
        ok: false, reasonCode: 'TEMPLATE_INVALID',
        detail: 'Template ' + field + ' exceeds the maximum length.',
      };
    }
  }

  function substitute(text) {
    return text.replace(/\{\{([^{}]*)\}\}/g, function (_whole, name) {
      var key = String(name).trim();
      return values[key] === undefined || values[key] === null ? '' : String(values[key]);
    });
  }

  var body = substitute(sources.body);
  var subject = substitute(sources.subject);
  var warnings = [];
  if (template && String(template.channel || '').trim().toUpperCase() === 'SMS') {
    var segmentation = smsSegmentation_(body);
    if (segmentation.exceeds_single_segment) {
      warnings.push({
        type: 'SMS_SEGMENTATION',
        detail: 'SMS body is ' + segmentation.length + ' characters and will use ' +
          segmentation.segments + ' segments.',
      });
    }
  }

  return {
    ok: true,
    reasonCode: '',
    subject: subject,
    body: body,
    warnings: warnings,
  };
}

// ---------------------------------------------------------------------------
// INC-07 email template approval and mode checks (additive; rendering unchanged)
// ---------------------------------------------------------------------------

var EMAIL_TEMPLATE_TEST_MARKERS_ = ['TEST', 'FIXTURE', 'FICTIONAL', 'FOR TESTING ONLY'];

function emailTemplateContainsTestCopy_(template) {
  var fields = ['subject', 'body', 'version', 'approved_by'];
  for (var f = 0; f < fields.length; f++) {
    var text = String(template && template[fields[f]] !== undefined ? template[fields[f]] : '');
    for (var m = 0; m < EMAIL_TEMPLATE_TEST_MARKERS_.length; m++) {
      if (text.toUpperCase().indexOf(EMAIL_TEMPLATE_TEST_MARKERS_[m]) !== -1) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Validate one selected email template for a mode. LIVE rejects fixture copy;
 * TEST may use it. Unknown placeholders and malformed braces fail closed.
 */
function validateEmailTemplateForMode_(template, mode) {
  if (!template) {
    return { ok: false, reasonCode: 'TEMPLATE_MISSING', detail: 'No approved email template was selected.' };
  }
  var subject = String(template.subject === undefined || template.subject === null ? '' : template.subject);
  var body = String(template.body === undefined || template.body === null ? '' : template.body);
  if (!subject.trim()) {
    return { ok: false, reasonCode: 'TEMPLATE_INVALID', detail: 'Email subject is empty.' };
  }
  if (/[\r\n]/.test(subject) || subject.length > NOTIFICATION_TEMPLATE_SUBJECT_MAX_) {
    return { ok: false, reasonCode: 'TEMPLATE_INVALID', detail: 'Email subject must be one line of at most 200 characters.' };
  }
  if (!body.trim()) {
    return { ok: false, reasonCode: 'TEMPLATE_INVALID', detail: 'Email body is empty.' };
  }
  if (body.length > NOTIFICATION_TEMPLATE_MAX_BODY_) {
    return { ok: false, reasonCode: 'TEMPLATE_INVALID', detail: 'Email body exceeds the maximum length.' };
  }
  var allowlist = notificationPlaceholderSet_();
  var fields = [['subject', subject], ['body', body]];
  for (var i = 0; i < fields.length; i++) {
    var tokens = parseTemplatePlaceholders_(fields[i][1]);
    if (tokens === null) {
      return { ok: false, reasonCode: 'TEMPLATE_INVALID', detail: 'Email template contains malformed placeholder braces.' };
    }
    var stripped = fields[i][1].replace(/\{\{[^{}]*\}\}/g, '');
    if (stripped.indexOf('{') !== -1 || stripped.indexOf('}') !== -1) {
      return { ok: false, reasonCode: 'TEMPLATE_INVALID', detail: 'Email template contains malformed placeholder braces.' };
    }
    for (var t = 0; t < tokens.length; t++) {
      if (!allowlist[tokens[t]]) {
        return { ok: false, reasonCode: 'TEMPLATE_INVALID', detail: 'Email template contains an unapproved placeholder.' };
      }
    }
  }
  if (!String(template.approved_by || '').trim()) {
    return { ok: false, reasonCode: 'TEMPLATE_NOT_APPROVED', detail: 'Email template approval is not recorded.' };
  }
  if (mode === EMAIL_MODE_LIVE_ && emailTemplateContainsTestCopy_(template)) {
    return { ok: false, reasonCode: 'TEMPLATE_TEST_COPY', detail: 'LIVE email cannot use fixture or test copy.' };
  }
  return { ok: true, reasonCode: '', detail: '', template: template };
}

/** Select and validate the one active approved email template for a notice type. */
function selectEmailTemplateForMode_(templates, noticeType, mode) {
  var selected = selectNotificationTemplate_(templates, noticeType, 'EMAIL');
  if (!selected.ok) {
    return {
      ok: false,
      reasonCode: selected.reasonCode,
      detail: 'Email template selection failed for ' + noticeType + '.',
      template: selected.template,
    };
  }
  return validateEmailTemplateForMode_(selected.template, mode);
}

/** Representative synthetic values for a TEST template send. No tenant data. */
function buildTestTemplateValues_(noticeType) {
  var values = {
    tenant_name: 'Test Recipient',
    property_unit: 'Test Property · Unit-1',
    rent_period: '2026-12',
    due_date: '2026-12-01',
    monthly_rent: '$1,500.00',
    unpaid_rent: '$1,500.00',
    unpaid_fee: '$0.00',
    late_fee: '$0.00',
    period_balance: '$1,500.00',
    prior_balance: '$0.00',
    total_due: '$1,500.00',
    as_of_date: '2026-12-06',
    lease_end_date: '2026-12-31',
    lease_end: '2026-12-31',
    contact_details: 'owner@fixture.test',
    business_name: 'Synthetic Demo Rentals',
  };
  if (noticeType === 'LEASE_RENEWAL') {
    values.rent_period = '2026-12-31';
  }
  return values;
}

/** Mask a recipient for operational evidence. Never returns the raw value. */
function maskNotificationRecipient_(channel, value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  if (!text) {return '';}
  if (channel === 'EMAIL') {
    var at = text.indexOf('@');
    if (at === -1) {return '***';}
    var local = text.slice(0, at);
    var domain = text.slice(at + 1);
    return (local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2)) + '***@' + domain;
  }
  var digits = text.replace(/[^\d]/g, '');
  return '***' + digits.slice(-4);
}
