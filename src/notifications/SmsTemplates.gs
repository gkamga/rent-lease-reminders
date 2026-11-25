/**
 * INC-08 PR-A: approved SMS template selection, validation and disclosure checks.
 *
 * Pure and provider-free. It never reads a workbook, writes consent, records
 * evidence or contacts a provider. Templates are rendered by the accepted INC-06
 * renderer; this module only enforces the SMS-specific approval and disclosure
 * rules that keep a reminder copy compliant and a segment estimate honest.
 *
 * LIVE copy must carry the landlord identity and both STOP and HELP
 * disclosures. TEST copy may use fixture text but must still carry STOP; a
 * missing HELP disclosure or identity is a warning, never a silent pass.
 */

var SMS_TEMPLATE_BODY_MAX_ = 1600;
var SMS_TEMPLATE_OPT_OUT_PATTERN_ = /\bSTOP\b/i;
var SMS_TEMPLATE_HELP_PATTERN_ = /\bHELP\b/i;
var SMS_TEMPLATE_IDENTITY_PLACEHOLDER_ = '{{business_name}}';
var SMS_TEMPLATE_TEST_MARKERS_ = ['TEST', 'FIXTURE', 'FICTIONAL', 'FOR TESTING ONLY'];

function smsTemplateFailure_(reasonCode, detail, template) {
  return {
    ok: false,
    reasonCode: reasonCode,
    detail: detail || reasonCode,
    template: template || null,
    warnings: [],
    segmentation: null,
  };
}

function smsTemplateContainsTestCopy_(template) {
  var fields = ['subject', 'body', 'version', 'approved_by'];
  for (var f = 0; f < fields.length; f++) {
    var text = String(template && template[fields[f]] !== undefined ? template[fields[f]] : '');
    for (var m = 0; m < SMS_TEMPLATE_TEST_MARKERS_.length; m++) {
      if (text.toUpperCase().indexOf(SMS_TEMPLATE_TEST_MARKERS_[m]) !== -1) {
        return true;
      }
    }
  }
  return false;
}

function smsPlanSegmentInfo_(body) {
  if (typeof smsAdapterSegmentInfo_ === 'function') {
    return smsAdapterSegmentInfo_(body);
  }
  var length = String(body === undefined || body === null ? '' : body).length;
  return {
    encoding: 'UCS-2',
    units: length,
    segments: length <= 70 ? 1 : Math.ceil(length / 67),
  };
}

/**
 * Validate one SMS template for a delivery mode.
 *
 * @param {Object} template Templates row.
 * @param {string} mode TEST or LIVE.
 * @returns {Object} {ok, reasonCode, detail, template, warnings, segmentation}
 */
function validateSmsTemplateForMode_(template, mode) {
  if (!template) {
    return smsTemplateFailure_('SMS_TEMPLATE_MISSING', 'No approved SMS template was selected.');
  }
  if (String(template.channel || '').trim().toUpperCase() !== 'SMS') {
    return smsTemplateFailure_('SMS_TEMPLATE_CHANNEL', 'The selected template is not an SMS template.', template);
  }
  if (!isTemplateActive_(template)) {
    return smsTemplateFailure_('SMS_TEMPLATE_INACTIVE', 'The selected SMS template is not active.', template);
  }
  if (!String(template.approved_by || '').trim()) {
    return smsTemplateFailure_('SMS_TEMPLATE_NOT_APPROVED', 'SMS template approval is not recorded.', template);
  }

  var body = String(template.body === undefined || template.body === null ? '' : template.body);
  if (!body.trim()) {
    return smsTemplateFailure_('SMS_TEMPLATE_INVALID', 'SMS body is empty.', template);
  }
  if (body.length > SMS_TEMPLATE_BODY_MAX_) {
    return smsTemplateFailure_('SMS_TEMPLATE_INVALID',
      'SMS body exceeds ' + SMS_TEMPLATE_BODY_MAX_ + ' characters.', template);
  }
  var tokens = parseTemplatePlaceholders_(body);
  if (tokens === null) {
    return smsTemplateFailure_('SMS_TEMPLATE_INVALID',
      'SMS template contains malformed placeholder braces.', template);
  }
  var allowlist = notificationPlaceholderSet_();
  for (var t = 0; t < tokens.length; t++) {
    if (!allowlist[tokens[t]]) {
      return smsTemplateFailure_('SMS_TEMPLATE_INVALID',
        'SMS template contains an unapproved placeholder.', template);
    }
  }

  var warnings = [];
  if (!SMS_TEMPLATE_OPT_OUT_PATTERN_.test(body)) {
    return smsTemplateFailure_('SMS_TEMPLATE_NO_OPT_OUT_DISCLOSURE',
      'SMS template must tell the recipient how to stop messages (STOP).', template);
  }
  if (!SMS_TEMPLATE_HELP_PATTERN_.test(body)) {
    if (mode === SMS_MODE_LIVE_) {
      return smsTemplateFailure_('SMS_TEMPLATE_NO_HELP_DISCLOSURE',
        'LIVE SMS template must include a HELP disclosure.', template);
    }
    warnings.push({
      type: 'SMS_HELP_DISCLOSURE_MISSING',
      detail: 'TEST SMS template has no HELP disclosure; LIVE copy requires one.',
    });
  }
  if (body.indexOf(SMS_TEMPLATE_IDENTITY_PLACEHOLDER_) === -1) {
    if (mode === SMS_MODE_LIVE_) {
      return smsTemplateFailure_('SMS_TEMPLATE_NO_IDENTITY',
        'LIVE SMS template must identify the landlord with ' + SMS_TEMPLATE_IDENTITY_PLACEHOLDER_ + '.', template);
    }
    warnings.push({
      type: 'SMS_IDENTITY_MISSING',
      detail: 'TEST SMS template has no landlord identity placeholder; LIVE copy requires one.',
    });
  }
  if (mode === SMS_MODE_LIVE_ && smsTemplateContainsTestCopy_(template)) {
    return smsTemplateFailure_('SMS_TEMPLATE_TEST_COPY',
      'LIVE SMS cannot use fixture or test copy.', template);
  }

  return {
    ok: true,
    reasonCode: '',
    detail: '',
    template: template,
    warnings: warnings,
    segmentation: smsPlanSegmentInfo_(body),
  };
}

/** Select and validate the one active approved SMS template for a notice type. */
function selectSmsTemplateForMode_(templates, noticeType, mode) {
  var selected = selectNotificationTemplate_(templates, noticeType, 'SMS');
  if (!selected.ok) {
    if (selected.reasonCode === 'TEMPLATE_MISSING') {
      return smsTemplateFailure_('SMS_TEMPLATE_MISSING',
        'No active SMS template exists for ' + noticeType + '.', null);
    }
    if (selected.reasonCode === 'TEMPLATE_CONFLICT') {
      return smsTemplateFailure_('SMS_TEMPLATE_CONFLICT',
        'More than one active SMS template exists for ' + noticeType + '.', null);
    }
    return smsTemplateFailure_('SMS_TEMPLATE_NOT_APPROVED',
      'SMS template selection failed for ' + noticeType + '.', selected.template);
  }
  return validateSmsTemplateForMode_(selected.template, mode);
}

/** TEST envelope. ASCII text only so the segment estimate stays GSM-7 safe. */
function buildTestSmsBodyEnvelope_(body) {
  return 'TEST MESSAGE - NO ACTION REQUIRED\n\n' +
    String(body === undefined || body === null ? '' : body);
}

/** Validate the rendered body immediately before a plan is accepted. */
function validateRenderedSmsBody_(body, mode) {
  var text = String(body === undefined || body === null ? '' : body);
  if (!text.trim()) {
    return { ok: false, reasonCode: 'SMS_TEMPLATE_RENDER_INVALID' };
  }
  if (text.length > SMS_TEMPLATE_BODY_MAX_) {
    return { ok: false, reasonCode: 'SMS_TEMPLATE_RENDER_INVALID' };
  }
  if (!SMS_TEMPLATE_OPT_OUT_PATTERN_.test(text)) {
    return { ok: false, reasonCode: 'SMS_TEMPLATE_NO_OPT_OUT_DISCLOSURE' };
  }
  if (mode === SMS_MODE_LIVE_ && !SMS_TEMPLATE_HELP_PATTERN_.test(text)) {
    return { ok: false, reasonCode: 'SMS_TEMPLATE_NO_HELP_DISCLOSURE' };
  }
  return { ok: true, reasonCode: '' };
}
