# INC-08 Twilio POC — Virtual Phone test procedure

**Status:** **PREPARED, NOT ACTIVATED.** This document is not authorization. It describes the single, separately authorized real-provider test that may follow the mocked adapter branch. Nothing here has been run, no message has been sent, no Twilio credential has been added, and no OAuth scope or deployment has been changed.

**Related:** `docs/INC-08-PLAN.md` §10.5, `docs/CONFIGURATION.md` (SMS properties), `src/notifications/SmsAdapter.gs` (the adapter under test), `tests/sms-adapter.test.mjs` (the mocked evidence that this procedure must not replace).

## 1. Scope of the authorized test

A single outbound SMS from the owner's Twilio trial sender to the owner's Twilio Virtual Phone, used only to prove that the adapter's request construction, authentication, endpoint pinning, response parsing and redaction work against the real Twilio Messages API.

The owner authorization must name, in writing:

| Term | Required value |
|---|---|
| Recipient | The owner's Twilio **Virtual Phone** only; no tenant, family member or third party |
| Sender | The Twilio trial sender number |
| Maximum messages | **1** |
| Time window | A named local date and window (for example, a 15-minute window) |
| Environment | A disposable copy of the DEV Apps Script project |
| Notice type | A POC message, not a rent, overdue or renewal notice |
| Prohibited | No tenant recipient, no LIVE mode, no trigger, no web-app deployment, no production workbook, no automatic retry |

Anything not named in that authorization is out of scope. A prior approval does not carry over to a second message.

## 2. Preconditions

1. A Twilio **trial** account owned by the landlord, with the trial sender number and the Virtual Phone already able to receive a Console-originated message (the owner has completed this).
2. A Twilio **API Key** (SID and secret). Do not use the account Auth Token for the routine test.
3. A disposable copy of the DEV Apps Script project. Do not run the test in PROD or in the accepted DEV project.
4. The adapter branch source (`src/notifications/SmsAdapter.gs`) present in the disposable copy.
5. A clean working tree on the adapter branch, recorded as a short commit SHA in the test evidence.
6. No tenant phone number and no real tenant record in the disposable copy's workbook. Use the synthetic DEV workbook or a blank disposable workbook.

## 3. Required Script Properties

Set these in the **disposable copy only**. Values are placeholders; never commit real values.

| Property | Value | Notes |
|---|---|---|
| `APP_ENV` | `DEV` | Required by the foundation |
| `ADMIN_EMAIL` | Owner address | Owner gate |
| `APP_TIME_ZONE` | `America/New_York` | Wall-clock and evidence |
| `SMS_SEND_MODE` | `DISABLED` | The adapter itself does not consult the mode; keep the global default safe |
| `SMS_KILL_SWITCH` | `true` (or absent) | Default ON; the adapter itself does not consult it |
| `TWILIO_ACCOUNT_SID` | `AC` + 32 hex characters | Account identifier |
| `TWILIO_API_KEY_SID` | `SK` + 32 hex characters | API Key identifier |
| `TWILIO_API_KEY_SECRET` | Secret value | **Script Properties only.** Never in source, the Sheet, HTML, logs or this document |
| `TWILIO_FROM` | Trial sender in E.164, `+1...` | POC sender |
| `TWILIO_MESSAGING_SERVICE_SID` | Empty | The POC uses `TWILIO_FROM`; set only one sender |
| `SMS_TEST_RECIPIENTS` | Exactly one E.164 value: the Virtual Phone | The adapter refuses zero, several, or a recipient equal to the sender |

The POC adapter is a low-level module. It does **not** enforce `SMS_SEND_MODE`, the SMS kill switch, per-run caps or consent. Those gates belong to the future dispatcher. The only permitted invocation is the single owner-authorized runner in §6; never wire the adapter to a web RPC, trigger or scheduled path for this test.

## 4. Manifest scope and authorization

The adapter requires the external-request scope only when the real transport is used.

1. In the **disposable copy**, add exactly one scope to `src/appsscript.json`:

   ```json
   "https://www.googleapis.com/auth/script.external_request"
   ```

2. Reauthorize the disposable copy and confirm the consent screen names external-service access.
3. Do not add Gmail, Drive-wide, URL Fetch beyond this scope, webhook or API-execution scopes.
4. The adapter branch itself does **not** change `src/appsscript.json`. If the test is not run, the scope stays absent. After the test, delete the disposable copy (or remove the scope and reauthorize) unless the owner separately approves keeping the scope.

## 5. Exact test message

Use this literal text. It is GSM-7, contains no tenant data, and fits one segment.

```text
TEST MESSAGE - NO ACTION REQUIRED. Rent & Lease Reminder Manager Twilio POC to the Virtual Phone. Reply STOP to opt out.
```

Expected adapter estimate: `encoding = GSM-7`, `segments = 1`.

Do not substitute a rent amount, tenant name, address, unit or lease detail.

## 6. Execution (owner-run, disposable copy only)

The repository does **not** contain a runner and must not gain a public provider RPC. In the disposable copy, add this temporary function in a **new file**, run it once from the editor, then delete the file and the disposable project.

```js
// TEMPORARY POC RUNNER — disposable copy only. Never commit, never deploy.
function runSmsPocTest() {
  var properties = PropertiesService.getScriptProperties().getProperties();
  var poc = readSmsPocConfiguration_(properties);
  if (!poc.ok) {
    Logger.log(JSON.stringify({ok: false, reasonCode: poc.reasonCode, errors: poc.errors}));
    return;
  }
  var result = submitSms_(poc.config, {
    to: poc.to,
    body: 'TEST MESSAGE - NO ACTION REQUIRED. Rent & Lease Reminder Manager Twilio POC to the Virtual Phone. Reply STOP to opt out.'
  });
  Logger.log(JSON.stringify(result));
}
```

Rules:

- The runner logs only the redacted `submitSms_` result. Never log `poc.config`, `buildTwilioMessageRequest_`, the Authorization header or the request payload.
- The runner calls the transport at most once. It has no retry loop.
- Run it exactly once in the authorized window. If it fails, stop and follow §9; do not run it again without a new authorization.
- Delete the runner file immediately after the run. Do not deploy the disposable copy as a web app.

## 7. Expected response

A successful Twilio Create Message call returns HTTP **201** with a body shaped like:

```json
{"sid":"SM…","status":"queued","num_segments":"1","price":null}
```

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
  "recipient_masked": "***0199",
  "segments_estimate": 1,
  "encoding": "GSM-7",
  "opt_out_blocked": false
}
```

Acceptance means Twilio accepted the request. It does **not** mean the Virtual Phone displayed the message. Do not describe the test as delivered until Twilio reports `delivered` or the owner confirms receipt.

## 8. Verification and evidence

1. Record the short commit SHA of the adapter branch and the disposable-copy source match.
2. Record the redacted runner output: `provider_id` (SID), `provider_status`, `num_segments`, `price`, `recipient_masked`, `segments_estimate`, `encoding`, `http_status`.
3. In the Twilio Console, open Monitor → Messaging → Logs and confirm exactly one message to the Virtual Phone with the same SID and the expected status.
4. Confirm the Virtual Phone received the exact text in §5.
5. Confirm no workbook tab changed. The adapter reads and writes no Sheet; the disposable copy's `SendLog`, `RunLog`, `AuditLog`, Charges, Payments, Allocations, Reconciliation, Holds and Fee tabs must be identical before and after.
6. Confirm no secret, complete phone number or message body appears in the execution log or any screenshot. The SID, masked recipient and status are acceptable.
7. Record whether Twilio reported `delivered` later. If not, report `ACCEPTED — delivery not confirmed`.

## 9. Failure handling — do not retry automatically

| Result | Meaning | Action |
|---|---|---|
| `TWILIO_AUTH_FAILED` (401/403) | API Key SID/secret or account SID is wrong, or the key was revoked | Stop. Verify the API Key belongs to the same account as `TWILIO_ACCOUNT_SID`. Do not retry until corrected and reauthorized |
| `TWILIO_INVALID_RECIPIENT` (21211, 21608, 21612, 21614) | The Virtual Phone is malformed, unverified in the trial, or cannot receive SMS | Stop. Verify the Virtual Phone in the Twilio Console. Do not substitute a tenant number |
| `TWILIO_INVALID_SENDER` (21606/21607) | `TWILIO_FROM` is not owned by the account | Stop. Correct the sender |
| `TWILIO_21610` (`OPT_OUT_BLOCKED`) | The trial sender/recipient pair is blocked by Advanced Opt-Out | Stop. Do not retry. Do not attempt to clear the provider block from the application. Follow Twilio's opt-out guidance and record the SID/status evidence |
| `TWILIO_REGISTRATION_FAILURE` (30034) | Trial/brand/campaign registration problem | Stop. Resolve in the Twilio Console |
| `TWILIO_RATE_LIMITED` (429) | Provider rate limit | Stop. Do not retry inside the window |
| `TWILIO_PROVIDER_ERROR` (5xx) | Twilio-side failure | Stop. Wait and reauthorize a new attempt |
| `TWILIO_TIMEOUT_UNKNOWN` or `TWILIO_OUTCOME_UNKNOWN` | The request may have been accepted | **Do not retry.** Check Twilio Console message logs and the SID first. A blind retry can send a second message |
| `TWILIO_TRANSPORT_UNAVAILABLE` | The scope is missing or the transport is unavailable | Stop. Add and authorize `script.external_request` in the disposable copy only |
| `TWILIO_PAYLOAD_INVALID` / `TWILIO_POC_CONFIG_INVALID` | Local configuration or copy is invalid | Correct the disposable copy. No provider call occurred |

## 10. Cleanup

1. Delete the temporary runner file.
2. Delete the disposable Apps Script project (and its Script Properties, including the secret). If the project is retained, remove `TWILIO_API_KEY_SECRET`, `TWILIO_API_KEY_SID`, `TWILIO_ACCOUNT_SID`, `TWILIO_FROM` and `SMS_TEST_RECIPIENTS`.
3. Revoke the POC API Key in the Twilio Console if it was created only for this test. Rotate it if there is any doubt it was exposed.
4. Remove `script.external_request` from the disposable copy and reauthorize, or delete the project.
5. Confirm no trigger and no web-app deployment exists for the disposable copy.
6. Confirm the main DEV and PROD projects, their Script Properties, the accepted workbook, `SendLog`, `RunLog`, `AuditLog` and every financial tab are unchanged.
7. Record the cleanup evidence (project deletion timestamp, key revocation, scope removal) with the test report.

## 11. Rollback

If anything is unclear or the message was not expected:

1. Stop; make no further requests.
2. Set `SMS_SEND_MODE=DISABLED` (already the default) and `SMS_KILL_SWITCH=true` in any project that could reach the adapter.
3. Delete the disposable project and revoke the POC API Key.
4. Check Twilio Console message logs for the SID and status before considering any further attempt.
5. Record the outcome; do not describe the test as passed.

## 12. What this procedure does not authorize

- A real message to a tenant, owner handset (other than the Virtual Phone), family member or any third party.
- A second message, a retry, a batch, a trigger, a schedule or a web deployment.
- `SMS_SEND_MODE=TEST` or `LIVE` in the accepted DEV or PROD project.
- A change to `src/appsscript.json`, the production workbook, or any production Script Property in the main project.
- Any claim that Twilio registration, brand/campaign approval, consent compliance or legal review is complete.
