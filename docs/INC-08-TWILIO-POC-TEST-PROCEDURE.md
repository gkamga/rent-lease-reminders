# INC-08 Twilio POC — Virtual Phone test procedure

**Status:** **PREPARED, NOT ACTIVATED.** This document is not authorization. It describes the single, separately authorized real-provider test that may follow the mocked adapter branch. Nothing here has been run, no message has been sent, no Twilio credential has been added, and no OAuth scope or deployment has been changed.

**Revision:** 2026-11-24. Twilio's current trial-account API constraints were re-checked against Twilio's documentation on this date. The earlier draft of this procedure assumed a custom message body; a trial account cannot send one. The pinned body is now a Twilio trial template identifier (see §3 and §7).

**Related:** `docs/INC-08-PLAN.md` §10.5, `docs/CONFIGURATION.md` (SMS properties), `src/notifications/SmsAdapter.gs` (the adapter under test), `tests/sms-adapter.test.mjs` (the mocked evidence that this procedure must not replace).

## 1. Scope of the authorized test

A single outbound SMS from the owner's Twilio trial sender to the owner's Twilio Virtual Phone, used only to prove that the adapter's request construction, authentication, endpoint pinning, response parsing and redaction work against the real Twilio Messages API.

The owner authorization must name, in writing:

| Term | Required value |
|---|---|
| Run ID | An opaque identifier recorded in the evidence, e.g. `poc-<date>-a` |
| Recipient | The Twilio **Virtual Phone** only; no tenant, family member or third party |
| Sender | The Twilio trial sender number shown in Console |
| Body mode | `TRIAL_TEMPLATE` — the pinned template identifier in §7 |
| Maximum messages | **1** |
| Time window | A named local date and window of **15 minutes or less**, with an ISO-8601 start and end that includes an explicit `Z` or `±hh:mm` offset |
| Environment | A disposable, standalone Apps Script project with no tenant data |
| Notice type | A POC message, not a rent, overdue or renewal notice |
| Prohibited | No tenant recipient, no LIVE mode, no trigger, no web-app deployment, no production workbook, no automatic retry |

Anything not named in that authorization is out of scope. A prior approval does not carry over to a second message.

## 2. Preconditions

1. A Twilio **trial** account owned by the landlord, still active and not expired, with the trial sender number and the Virtual Phone already able to receive a Console-originated message (the owner has completed this).
2. A dedicated **API Key** (SID and secret) created for this POC. Do not use the account Auth Token.
3. A disposable, standalone Apps Script project. Do not run the test in PROD or in the accepted DEV project.
4. The adapter branch source (`src/notifications/SmsAdapter.gs`), plus the two helpers it calls (`isValidE164_` and `maskNotificationRecipient_`), copied into the disposable project.
5. A clean working tree on the adapter branch, recorded as a short commit SHA in the test evidence.
6. No tenant phone number and no real tenant record anywhere in the disposable project or its Script Properties.

## 3. Trial-account compatibility (verified constraints)

These constraints were checked against Twilio's current documentation on 2026-11-24. They are provider rules, not application configuration.

| Constraint | Verified Twilio behavior | Consequence for this POC |
|---|---|---|
| Recipient | Trial accounts send only to verified US numbers; Twilio's Virtual Phone guide separately states that a trial number can send to the Virtual Phone | Send only to the Virtual Phone; no other recipient, even a verified owner handset |
| Sender | On a trial account the `From` request parameter is **pinned to the account's single assigned trial number**; any other sender is rejected with Twilio error **21607** ("The from phone number must be the sandbox phone number for trial accounts"). The Virtual Phone guide pairs the trial number as `From` with the Virtual Phone toll-free number as `To` | `TWILIO_FROM` is the assigned Console trial sender; the adapter pins `From` to exactly that value, and `TWILIO_MESSAGING_SERVICE_SID` stays empty |
| API parameters | Twilio's trial note lists `to`, `body` and `statusCallback` as the only parameters a trial account may set or change; `from` is absent from that list because it is not a free parameter — it is fixed to the assigned trial sender | Send `To` and `Body`, plus `From` pinned to the assigned trial sender (see the Sender row). Do **not** send `ValidityPeriod`, `MessagingServiceSid` or `StatusCallback` |
| Body | The `body` parameter "Must specify one of the following Twilio templates"; a custom body or unknown template fails with error **572006** | The pinned `Body` is `sms_internal_alerts`; no custom literal is sendable while the account is on trial |
| Segments | Trial accounts enforce a stricter segment limit; a multi-segment trial message fails with error **30044** | The template identifier is 19 GSM-7 characters and one segment; do not substitute or lengthen it |
| Region | Trial recipients must be US numbers | Use the US trial sender and the Virtual Phone only |
| Expiry | A trial expires after 30 days | Confirm the trial is active and has remaining units before the window |
| Rendered text | Twilio renders the selected template; the exact rendered text is not documented on the current trial page. A trial prefix is commonly reported by operators but is not stated on that page | Do not assert the rendered text. Record what the Virtual Phone displays, including any prefix |

Allowed trial template identifiers (exact strings): `sms_2fa`, `sms_appointment_reminders`, `sms_order_confirmation`, `sms_delivery_updates`, `sms_customer_support`, `sms_marketing_promotions`, `sms_event_notifications`, `sms_account_alerts`, `sms_feedback_surveys`, `sms_internal_alerts`.

The POC pins `sms_internal_alerts`. Changing it requires a new written authorization and a matching change to the runner constant.

## 4. Disposable Apps Script project

The adapter reads no workbook, so the disposable project needs no spreadsheet at all. Do not attach, open or copy the production workbook, and do not copy production Script Properties.

1. Create a new **standalone** Apps Script project (script.google.com → New project). Record its project ID and creation time in the evidence.
2. Add only these application files, copied verbatim from the recorded adapter-branch SHA:
   - `src/notifications/SmsAdapter.gs`
   - `src/services/Validation.gs` (for `isValidE164_`)
   - `src/notifications/Templates.gs` (for `maskNotificationRecipient_`)
3. Do not install a trigger. Do not deploy it as a web app. Do not run `doGet`, `onOpen` or any application RPC.
4. Leave `appsscript.json` unchanged until §6 authorizes the single external-request scope.
5. Set only the Script Properties in §5. Never set a tenant value.

## 5. Required Script Properties

Set these in the **disposable project only**. Values are placeholders; never commit real values.

| Property | Value | Notes |
|---|---|---|
| `APP_ENV` | `DEV` | Required by the foundation |
| `ADMIN_EMAIL` | Owner address | Owner gate |
| `APP_TIME_ZONE` | `America/New_York` | Wall-clock and evidence |
| `SMS_SEND_MODE` | `DISABLED` | The adapter itself does not consult the mode; keep the global default safe |
| `SMS_KILL_SWITCH` | `true` (or absent) | Default ON; the adapter itself does not consult it |
| `TWILIO_ACCOUNT_SID` | `AC` + 32 hex characters | Account identifier |
| `TWILIO_API_KEY_SID` | `SK` + 32 hex characters | Dedicated POC API Key identifier |
| `TWILIO_API_KEY_SECRET` | Secret value | **Script Properties only.** Never in source, the Sheet, HTML, logs or this document |
| `TWILIO_FROM` | Trial sender in E.164, `+1…` | The exact trial sender shown in Console |
| `TWILIO_MESSAGING_SERVICE_SID` | Empty | The POC uses `TWILIO_FROM`; a Messaging Service is not part of the trial flow |
| `SMS_TEST_RECIPIENTS` | Exactly one E.164 value: the Virtual Phone | The adapter refuses zero, several, or a recipient equal to the sender |
| `SMS_POC_RUN_ID` | The authorization's run ID | Checked by the runner |
| `SMS_POC_WINDOW_START` | ISO-8601 start with `Z` or `±hh:mm` | 15-minute maximum window |
| `SMS_POC_WINDOW_END` | ISO-8601 end with `Z` or `±hh:mm` | Must be after the start |
| `SMS_POC_SENDER` | The approved trial sender in E.164 | Must equal `TWILIO_FROM` and a US `+1` number |
| `SMS_POC_RECIPIENT` | The approved Virtual Phone in E.164 | Must equal `SMS_TEST_RECIPIENTS` and a US `+1` number |
| `SMS_POC_BODY` | `sms_internal_alerts` | Must equal the runner's pinned template constant |
| `SMS_POC_ATTEMPT_STATE` | Unset before the run | The runner writes it; never set it by hand |

The POC adapter is a low-level module. It does **not** enforce `SMS_SEND_MODE`, the SMS kill switch, per-run caps or consent. Those gates belong to the future dispatcher. The only permitted invocation is the single owner-authorized runner in §8; never wire the adapter to a web RPC, trigger or scheduled path for this test.

## 6. Manifest scope and authorization

The adapter requires the external-request scope only when the real transport is used.

1. **Do not add the scope yet.** First obtain written authorization naming every term in §1.
2. After authorization, in the **disposable project**, add exactly one scope to `appsscript.json`:

   ```json
   "https://www.googleapis.com/auth/script.external_request"
   ```

3. Reauthorize the disposable project and confirm the consent screen names external-service access.
4. Do not add Gmail, Drive-wide, URL Fetch beyond this scope, webhook or API-execution scopes, even if the consent screen offers them.
5. The adapter branch itself does **not** change `src/appsscript.json`. If the test is not run, the scope stays absent. After the test, delete the disposable project (or remove the scope and reauthorize) unless the owner separately approves keeping the scope.

## 7. Exact test body

During the trial, the request `Body` is a **template identifier**, not the delivered text. Use this literal:

```text
sms_internal_alerts
```

Twilio's predefined template content is what the Virtual Phone renders. The adapter's `segments_estimate` describes the identifier it was given (GSM-7, 1 segment); it does not describe the rendered template message. Twilio's `num_segments` in the response is authoritative.

Do not substitute the former custom literal. A trial account rejects a custom body with error **572006**, and a message that would split into multiple segments can fail with **30044**.

**Upgraded-account mode (not authorized by this procedure):** if the owner later upgrades the Twilio account, a custom body becomes possible. That is a billing and account change outside this authorization and would need a new procedure and a new authorization. The former literal was:

```text
TEST MESSAGE - NO ACTION REQUIRED. Rent & Lease Reminder Manager Twilio POC to the Virtual Phone. Reply STOP to opt out.
```

## 8. Execution — one-shot runner (owner-run, disposable project only)

The repository does **not** contain a runner and must not gain a public provider RPC. In the disposable project, add this temporary code in a **new file**, replace the placeholder with the number shown in Console → Messaging → Virtual Phone, run it once from the editor, then delete the file and the disposable project.

The runner refuses to send unless all of these are true:

- Every `SMS_POC_*` approval property is present and non-empty.
- The current time is inside the authorized window, the window has an explicit offset, and it is 15 minutes or less.
- The resolved sender is exactly `SMS_POC_SENDER`, is `TWILIO_FROM`, and is a US `+1` number.
- The resolved recipient is exactly `SMS_POC_RECIPIENT`, `SMS_TEST_RECIPIENTS`, the pinned Virtual Phone constant, and differs from the sender.
- The approved body is exactly the pinned trial template.
- `SMS_POC_ATTEMPT_STATE` is unset. The runner claims it before the call, so a crash, timeout or rerun cannot produce a second message.

```js
// TEMPORARY POC RUNNER — disposable copy only. Never commit, never deploy.
// Replace the Virtual Phone placeholder with the value shown in the Console.
var SMS_POC_VIRTUAL_PHONE_ = '<VIRTUAL_PHONE_E164>';
var SMS_POC_TRIAL_BODY_ = 'sms_internal_alerts';
var SMS_POC_MAX_WINDOW_MS_ = 15 * 60 * 1000;
var SMS_POC_STATE_KEY_ = 'SMS_POC_ATTEMPT_STATE';
var SMS_POC_REQUIRED_KEYS_ = [
  'SMS_POC_RUN_ID',
  'SMS_POC_WINDOW_START',
  'SMS_POC_WINDOW_END',
  'SMS_POC_SENDER',
  'SMS_POC_RECIPIENT',
  'SMS_POC_BODY'
];

function smsPocRunnerStop_(reason, detail) {
  Logger.log(JSON.stringify({
    ok: false,
    outcome: 'REFUSED_OR_STOPPED',
    reason: reason,
    detail: detail || ''
  }));
}

function smsPocWindowCheck_(startText, endText, nowMs) {
  var iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!iso.test(startText) || !iso.test(endText)) {
    return { ok: false, detail: 'window must be ISO-8601 with an explicit Z or +/-hh:mm offset' };
  }
  var start = Date.parse(startText);
  var end = Date.parse(endText);
  if (!isFinite(start) || !isFinite(end)) {
    return { ok: false, detail: 'window timestamps did not parse' };
  }
  if (start >= end) {
    return { ok: false, detail: 'window start must precede the end' };
  }
  if (end - start > SMS_POC_MAX_WINDOW_MS_) {
    return { ok: false, detail: 'window exceeds 15 minutes' };
  }
  if (nowMs < start || nowMs > end) {
    return { ok: false, detail: 'now is outside the approved window' };
  }
  return { ok: true };
}

function smsPocClaimOnce_(props, runId) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { ok: false, detail: 'could not acquire the attempt lock' };
  }
  try {
    var existing = props.getProperty(SMS_POC_STATE_KEY_);
    if (existing) {
      return { ok: false, detail: 'attempt state already recorded: ' + existing };
    }
    props.setProperty(SMS_POC_STATE_KEY_,
      'CLAIMED|' + runId + '|' + new Date().toISOString());
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function smsPocFinalize_(props, runId, result) {
  var state = result.classification === 'ACCEPTED'
    ? 'SUBMITTED_ACCEPTED'
    : (result.classification === 'UNKNOWN_REVIEW' ? 'UNKNOWN_NO_RETRY' : 'FAILED_DEFINITE');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    Logger.log(JSON.stringify({
      ok: false, outcome: 'FINALIZE_LOCK_FAILED', state: state, run_id: runId
    }));
    return;
  }
  try {
    props.setProperty(SMS_POC_STATE_KEY_,
      state + '|' + runId + '|' + new Date().toISOString() + '|' +
      (result.provider_id || ''));
  } finally {
    lock.releaseLock();
  }
}

function runSmsPocTest() {
  var props = PropertiesService.getScriptProperties();
  var values = props.getProperties();
  var missing = SMS_POC_REQUIRED_KEYS_.filter(function (key) {
    return !values[key] || String(values[key]).trim() === '';
  });
  if (missing.length > 0) {
    smsPocRunnerStop_('MISSING_APPROVAL_PROPERTY', missing.join(', '));
    return;
  }

  var runId = String(values.SMS_POC_RUN_ID).trim();
  var windowCheck = smsPocWindowCheck_(
    String(values.SMS_POC_WINDOW_START).trim(),
    String(values.SMS_POC_WINDOW_END).trim(),
    Date.now());
  if (!windowCheck.ok) {
    smsPocRunnerStop_('WINDOW_REJECTED', windowCheck.detail);
    return;
  }

  var poc = readSmsPocConfiguration_(values);
  if (!poc.ok) {
    smsPocRunnerStop_(poc.reasonCode || 'TWILIO_POC_CONFIG_INVALID',
      (poc.errors || []).join('; '));
    return;
  }

  var approvedSender = String(values.SMS_POC_SENDER).trim();
  var approvedRecipient = String(values.SMS_POC_RECIPIENT).trim();
  var approvedBody = String(values.SMS_POC_BODY).trim();
  var usE164 = /^\+1\d{10}$/;

  if (poc.config.sender.type !== 'FROM' ||
      poc.config.sender.value !== approvedSender ||
      approvedSender !== String(values.TWILIO_FROM || '').trim() ||
      !usE164.test(approvedSender)) {
    smsPocRunnerStop_('SENDER_MISMATCH',
      'the resolved sender is not the approved US trial sender');
    return;
  }
  if (poc.to !== approvedRecipient ||
      approvedRecipient !== SMS_POC_VIRTUAL_PHONE_ ||
      approvedRecipient === approvedSender ||
      !usE164.test(approvedRecipient)) {
    smsPocRunnerStop_('RECIPIENT_MISMATCH',
      'the resolved recipient is not the approved US Virtual Phone');
    return;
  }
  if (approvedBody !== SMS_POC_TRIAL_BODY_) {
    smsPocRunnerStop_('BODY_MISMATCH',
      'the approved body is not the pinned trial template');
    return;
  }

  var claim = smsPocClaimOnce_(props, runId);
  if (!claim.ok) {
    smsPocRunnerStop_('ATTEMPT_REFUSED', claim.detail);
    return;
  }

  // Exactly one transport call. No retry, loop, fallback or second attempt.
  var result;
  try {
    result = submitSms_(poc.config, { to: poc.to, body: SMS_POC_TRIAL_BODY_ });
  } catch (error) {
    result = {
      classification: 'UNKNOWN_REVIEW',
      reason_code: 'TWILIO_RUNNER_EXCEPTION',
      application_status: 'UNKNOWN_REVIEW',
      provider_id: '',
      provider_status: '',
      error_code: '',
      error_message: '',
      http_status: null,
      num_segments: null,
      price: null,
      segments_estimate: null,
      encoding: '',
      opt_out_blocked: false
    };
  }

  smsPocFinalize_(props, runId, result);

  Logger.log(JSON.stringify({
    ok: result.classification === 'ACCEPTED',
    run_id: runId,
    window_start: String(values.SMS_POC_WINDOW_START).trim(),
    window_end: String(values.SMS_POC_WINDOW_END).trim(),
    sender_masked: poc.config.sender.masked,
    recipient_masked: poc.toMasked,
    body_mode: 'TRIAL_TEMPLATE',
    body_template: approvedBody,
    classification: result.classification,
    reason_code: result.reason_code,
    application_status: result.application_status,
    provider_id: result.provider_id,
    provider_status: result.provider_status,
    error_code: result.error_code,
    error_message: result.error_message,
    http_status: result.http_status,
    num_segments: result.num_segments,
    price: result.price,
    segments_estimate: result.segments_estimate,
    encoding: result.encoding,
    opt_out_blocked: result.opt_out_blocked
  }));
}
```

Rules:

- The runner logs only the redacted `submitSms_` result and the masked sender/recipient. Never log `poc.config`, `buildTwilioMessageRequest_`, the Authorization header or the request payload.
- The runner calls the transport at most once. It has no retry loop, and the attempt state blocks a rerun even after a crash.
- Run it exactly once in the authorized window. If it fails, stop and follow §11; do not reset `SMS_POC_ATTEMPT_STATE` or run it again without a new authorization.
- Delete the runner file immediately after the run. Do not deploy the disposable project as a web app.

## 9. Expected provider response

A successful Twilio Create Message call returns HTTP **201** (the adapter also accepts 200) with a body shaped like:

```json
{"sid":"SM…","status":"queued","num_segments":"1","price":null}
```

Documented initial statuses vary:

| Initial status | Meaning | Adapter mapping |
|---|---|---|
| `queued` | Typical initial status for a direct `From` number without a Messaging Service; expected here | `ACCEPTED` |
| `accepted` | Initial status for an immediate Messaging Service message with no specific `From`; not used here | `ACCEPTED` |
| `sending`, `sent`, `delivered` | Provider advanced before responding; allowed | `ACCEPTED` / `DELIVERED` |
| `failed`, `undelivered`, `canceled` | Creation accepted but the message failed; not a successful POC | `UNDELIVERED` |

`num_segments` is a JSON string in the Twilio response; the adapter converts it to a number. `price` is often `null` or a negative decimal string on a trial account.

The redacted adapter result must look like:

```json
{
  "ok": true,
  "accepted": true,
  "classification": "ACCEPTED",
  "reason_code": "",
  "application_status": "ACCEPTED",
  "provider_id": "SM…",
  "provider_status": "queued",
  "error_code": "",
  "error_message": "",
  "num_segments": 1,
  "price": null,
  "http_status": 201,
  "recipient_masked": "***4236",
  "segments_estimate": 1,
  "encoding": "GSM-7",
  "opt_out_blocked": false
}
```

`segments_estimate` is the estimate for the template identifier, not the rendered message. Acceptance means Twilio accepted the request. It does **not** mean the Virtual Phone displayed the message. Do not describe the test as delivered until Twilio reports `delivered` or the owner confirms receipt.

## 10. Verification and evidence

1. Record the short commit SHA of the adapter branch, the disposable project ID and the run ID.
2. Record the redacted runner output: `provider_id` (SID), `provider_status`, `num_segments`, `price`, `recipient_masked`, `segments_estimate`, `encoding`, `http_status`, `body_template` and `application_status`.
3. In the Twilio Console, open Monitor → Messaging → Logs and confirm exactly one message to the Virtual Phone with the same SID and the expected status. Record any error code, including asynchronous `30044` or `572006`.
4. Confirm the Virtual Phone received the templated message. Record the rendered text exactly as displayed, including any trial prefix. Do not assert that it matches the template identifier or any custom literal.
5. Confirm the disposable project has no workbook tabs and no trigger. The adapter reads and writes no Sheet.
6. Confirm no secret, complete phone number or Authorization header appears in the execution log or any screenshot. The SID, masked recipient and status are acceptable.
7. Record whether Twilio reported `delivered` later. If not, report `ACCEPTED — delivery not confirmed`.
8. Record the `SMS_POC_ATTEMPT_STATE` value as evidence of the one-shot claim.

## 11. Failure handling — do not retry automatically

| Result | Meaning | Action |
|---|---|---|
| `TWILIO_AUTH_FAILED` (401/403) | API Key SID/secret or account SID is wrong, or the key was revoked | Stop. Verify the API Key belongs to the same account as `TWILIO_ACCOUNT_SID`. Do not retry until corrected and reauthorized |
| `TWILIO_INVALID_RECIPIENT` (21211, 21608, 21612, 21614) | The Virtual Phone is malformed, unverified in the trial, or cannot receive SMS | Stop. Verify the Virtual Phone in the Twilio Console. Do not substitute a tenant number |
| `TWILIO_INVALID_SENDER` (21606/21607) | `TWILIO_FROM` is not the trial sender | Stop. Correct the sender |
| `TWILIO_21610` (`OPT_OUT_BLOCKED`) | The trial sender/recipient pair is blocked by Advanced Opt-Out | Stop. Do not retry. Do not attempt to clear the provider block from the application. Follow Twilio's opt-out guidance and record the SID/status evidence |
| `TWILIO_REGISTRATION_FAILURE` (30034) | Trial/brand/campaign registration problem | Stop. Resolve in the Twilio Console |
| `TWILIO_ERROR_572006` | Invalid template name or a custom body on a trial account | Stop. Use the pinned template exactly; do not retry until corrected and reauthorized |
| `TWILIO_ERROR_30044` | Trial message length/segment limit exceeded | Stop. Do not lengthen the body or retry; resolve in the Twilio Console |
| `TWILIO_RATE_LIMITED` (429) | Provider rate limit | Stop. Do not retry inside the window |
| `TWILIO_PROVIDER_ERROR` (5xx) | Twilio-side failure | Stop. Wait and reauthorize a new attempt |
| `TWILIO_TIMEOUT_UNKNOWN` or `TWILIO_OUTCOME_UNKNOWN` | The request may have been accepted | **Do not retry.** Check Twilio Console message logs and the SID first. A blind retry can send a second message |
| `TWILIO_TRANSPORT_UNAVAILABLE` | The scope is missing or the transport is unavailable | Stop. Add and authorize `script.external_request` in the disposable project only |
| `TWILIO_PAYLOAD_INVALID` / `TWILIO_POC_CONFIG_INVALID` | Local configuration or copy is invalid | Correct the disposable project. No provider call occurred |
| `MISSING_APPROVAL_PROPERTY`, `WINDOW_REJECTED`, `SENDER_MISMATCH`, `RECIPIENT_MISMATCH`, `BODY_MISMATCH`, `ATTEMPT_REFUSED` | The runner refused before any provider call | Stop. Correct the disposable project or obtain a new authorization. Do not reset the attempt state |

## 12. Cleanup and credential revocation

1. Delete the temporary runner file.
2. Delete the disposable Apps Script project (and its Script Properties, including the secret and `SMS_POC_ATTEMPT_STATE`). If the project is retained, remove `TWILIO_API_KEY_SECRET`, `TWILIO_API_KEY_SID`, `TWILIO_ACCOUNT_SID`, `TWILIO_FROM`, `SMS_TEST_RECIPIENTS` and every `SMS_POC_*` property.
3. Revoke the POC API Key in the Twilio Console (Settings → API keys & auth tokens). The secret is shown only once; if it was lost or exposed, revoke the key and create a new one rather than reusing it.
4. Remove `script.external_request` from the disposable project and reauthorize, or delete the project.
5. Confirm no trigger and no web-app deployment exists for the disposable project.
6. Confirm the main DEV and PROD projects, their Script Properties, the accepted workbook, `SendLog`, `RunLog`, `AuditLog` and every financial tab are unchanged.
7. Record the cleanup evidence (project deletion timestamp, key revocation, scope removal) with the test report. Do not make a post-revocation API call to "verify" the key; that would be an unauthorized live request.

## 13. Rollback

If anything is unclear or the message was not expected:

1. Stop; make no further requests.
2. Set `SMS_SEND_MODE=DISABLED` (already the default) and `SMS_KILL_SWITCH=true` in any project that could reach the adapter.
3. Delete the disposable project and revoke the POC API Key.
4. Check Twilio Console message logs for the SID and status before considering any further attempt.
5. Record the outcome; do not describe the test as passed.

## 14. What this procedure does not authorize

- A real message to a tenant, owner handset (other than the Virtual Phone), family member or any third party.
- A second message, a retry, a batch, a trigger, a schedule or a web deployment.
- A custom message body, a Twilio account upgrade, or any billing change; the trial template is the only permitted body mode.
- `SMS_SEND_MODE=TEST` or `LIVE` in the accepted DEV or PROD project.
- A change to `src/appsscript.json`, the production workbook, or any production Script Property in the main project.
- Any claim that Twilio registration, brand/campaign approval, consent compliance or legal review is complete.
