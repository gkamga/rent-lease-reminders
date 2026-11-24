# INC-08 — Twilio Virtual Phone POC execution report

**Status:** The owner executed the single authorized Twilio Virtual Phone test once on
2026-11-24 and reported that Twilio accepted and queued the message. The application
classified the submission `ACCEPTED`. This report records the owner-supplied evidence
and the checks that were actually performed locally against the repository. It is
**not** an acceptance of INC-08 Step 2, of SMS integration, or of live delivery, and
it authorizes no second message.

**Adapter baseline:** `feature/inc-08-sms-adapter-poc` at `448f74d`.
**Procedure:** `docs/INC-08-TWILIO-POC-TEST-PROCEDURE.md`.
**Documentation correction:** `3b7efac`.

## 1. Authorized test and execution

The test was the one outbound SMS defined by the procedure: the owner's Twilio trial
sender to the owner's Twilio Virtual Phone, a disposable standalone Apps Script
project, trial-template body, no tenant recipient, no trigger, no web deployment, no
production workbook and no automatic retry.

## 2. Evidence (owner-reported)

| Item | Value |
|---|---|
| Run ID | `inc08-poc-002` |
| Execution time | 2026-11-24 17:44:39 EST (22:44:39 UTC) |
| HTTP response | 201 |
| Application classification | `ACCEPTED` |
| Provider status | `queued` |
| Message SID | `SM***f112` |
| Message segments | 1 |
| Reported price | USD 0.0083 |
| Body mode | `TRIAL_TEMPLATE` (`sms_internal_alerts`) |
| Twilio Console | One outgoing API message recorded |
| Virtual Phone | Trial message displayed |

The complete SID is retained by the owner in the Twilio Console and run evidence. It
is masked here because the repository security scan classifies a full 34-character SID
as an opaque token; the masked form plus the run ID is the traceable reference.

Acceptance of the create request is not proof of delivery. Twilio reported `queued` at
the observation, so the correct description is **ACCEPTED, delivery not confirmed**.

## 3. Verification results

| Check | Result | Basis / remaining action |
|---|---|---|
| Exactly one submitted API message | Owner-reported | One message in the Twilio Console. The runner's final `SMS_POC_ATTEMPT_STATE` value was not supplied; owner should record it as the one-attempt evidence. |
| Execution window matches the written authorization | **Not reconcilable locally** | The timestamp is recorded, but the written authorization terms (ISO-8601 start/end with offset) are not in the repository or workspace. Owner must supply the authorized window to complete the reconciliation. |
| No tenant, financial or production data modified | Code-verified; production not inspected | `SmsAdapter.gs` has no `SpreadsheetApp`, storage, consent or audit reference (grep). The disposable project is standalone with no workbook. The repository is unchanged at `448f74d`. The production workbook was not accessed, so the owner must confirm `SendLog`, `RunLog`, `AuditLog` and financial tabs are unchanged. |
| POC API key revoked | **Not verifiable locally** | Procedure §12 forbids a post-revocation API call, so no live check was made. Owner must confirm revocation and the Console timestamp. |
| Plaintext credential file removed from the checkout | Verified absent | No `.env`, credential, token or `.clasp*.json` file is present or tracked; no `AC`/`SK` credential shape appears in the working tree or in reachable Git history. Whether an earlier file was *securely erased* cannot be proven after the fact; the owner should confirm the secret existed only in Script Properties. |
| Disposable runner and project removed | **Not complete** | `~/twilio-poc-disposable/` (outside the checkout) still contains `Runner.gs` with the Virtual Phone value, `appsscript.json` with `script.external_request`, and `.clasp.json`. Remote project deletion cannot be verified locally. Owner must delete the Apps Script project and the local directory, or strip the runner, secret, scope and properties. |
| No tenant or third-party recipient | Owner-reported | The recipient was the Virtual Phone only. |

## 4. Repository-side checks performed

- `npm run check`: lint, 584 Node tests and 15 Python tests pass, synthetic-data
  validation passes and the security scan passes (139 files; protected fixtures
  unchanged).
- `tests/tooling.test.mjs` confirms `SmsAdapter.gs` is the only application module
  that references `UrlFetchApp` or `api.twilio.com`, that no module defines `doPost`,
  and that `MailApp` remains confined to `EmailAdapter.gs`.
- `src/appsscript.json` is unchanged and still has no
  `https://www.googleapis.com/auth/script.external_request` scope.
- The disposable project manifest is the only place the external-request scope
  appears, and it is outside the repository.

## 5. PR #10 review and merge readiness

PR #10 (`feature/inc-08-sms-adapter-poc` → `main`) contains the mocked adapter, its
tests, the tooling boundary test, and the POC procedure. At review time the branch adds
the correction `3b7efac` and this report; the PR was `MERGEABLE` with a clean merge
state before those commits.

Reviewed surface:

- Request construction pins the HTTPS Messages endpoint, the POST method, the Basic
  authorization header and the form payload; the secret appears only in the header.
- Response classification distinguishes `ACCEPTED`, `DELIVERED`, `UNDELIVERED`,
  `OPT_OUT_BLOCKED`, definite `FAILED` and `UNKNOWN_REVIEW`; 2xx without a SID is
  `UNKNOWN_REVIEW`, not a false acceptance.
- Transport absence (`UrlFetchApp` or scope) is a definite pre-send failure; timeouts
  and ambiguous throws are `UNKNOWN_REVIEW`; there is no retry.
- Results and error text are redacted; no secret or full phone number is returned.

No blocking defect was found in the adapter boundary. **Merge requires explicit owner
approval**, and the two new local commits must be pushed before the PR reflects the
final head.

Non-blocking observations for the integration phase:

- Adapter configuration accepts either `TWILIO_FROM` or a Messaging Service SID, while
  the validated `TEST`/`LIVE` settings require a Messaging Service SID. The dispatcher
  must choose and enforce one sender model before send-path work.
- `SendLog` stores `provider_id` and status but not the raw provider status or a
  delivery-status timestamp. Provider status tracking needs a defined evidence path.

## 6. Remaining owner actions to close the POC

1. Supply the authorized ISO-8601 execution window and the final
   `SMS_POC_ATTEMPT_STATE` value so the window and one-attempt claims can be recorded.
2. Confirm the POC API key was revoked (Console timestamp).
3. Delete the disposable Apps Script project, or remove the secret, `TWILIO_*` and
   `SMS_POC_*` properties, and the external-request scope.
4. Delete `~/twilio-poc-disposable/` after confirming no evidence is needed; the local
   runner still contains the Virtual Phone value.
5. Confirm the production workbook, `SendLog`, `RunLog`, `AuditLog` and financial tabs
   are unchanged.
6. Approve or decline the PR #10 merge.

## 7. What this report does not authorize

- A second message, retry, batch, trigger, schedule or web deployment.
- SMS integration with the notification engine, `SMS_SEND_MODE=TEST` or `LIVE`, or any
  production provider send.
- A change to `src/appsscript.json`, the production workbook or any production Script
  Property.
- Any claim that Twilio registration, brand/campaign approval, consent compliance or
  legal review is complete.
