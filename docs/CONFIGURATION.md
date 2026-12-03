# Configuration and secret inventory

INC-00 uses Apps Script **Script Properties**, not operating-system environment variables. Node tooling needs no credentials or `.env`. Only `APP_ENV` and `ADMIN_EMAIL` are needed to display the landing page. HTML/health never contain identities, project/workbook IDs, or raw properties.

## Environment separation

Use separate owner-controlled Apps Script projects and private Google workbooks for DEV and PROD, with distinct project and workbook IDs. Configure properties independently through **Project Settings → Script Properties**. Never copy populated PROD properties to DEV or point DEV at a production workbook. The same owner may own both environments; ownership must be confirmed by the landlord.

| File | Purpose | Repository treatment |
|---|---|---|
| `.clasp.json.example` | DEV target template, `rootDir=src` | Placeholders only |
| `.clasp.prod.json.example` | PROD target template | Placeholders only |
| `.clasp.dev.json`, `.clasp.prod.json` | Actual separate project targets | Ignored; commit guard rejects |
| `.clasprc.json` / OAuth caches | `clasp login` credentials, normally in owner's home directory | Never commit |
| `config/dev.script-properties.json.example` | DEV property inventory | Placeholders/disabled flags only |
| `config/prod.script-properties.json.example` | PROD property inventory | Placeholders/disabled flags only |
| Populated `*.script-properties.json`, `.env*`, private keys | Local configuration/secrets if exported | Ignored; commit guard rejects |

## Current Script Properties

PropertiesService values are strings. Feature-flag matching is exact. Missing flags default to disabled delivery/enabled dry run; empty or malformed supplied flags fail closed. `APP_ENV` is required, with no default.

| Key | DEV example | PROD example | Used in INC-00? |
|---|---|---|---|
| `APP_ENV` | `DEV` | `PROD` | Yes; allowlisted |
| `ADMIN_EMAIL` | `REPLACE_WITH_DEV_OWNER_EMAIL` | `REPLACE_WITH_PROD_OWNER_EMAIL` | Yes; required server-side identity check |
| `SHEET_ID` | `REPLACE_WITH_PRIVATE_SYNTHETIC_WORKBOOK_ID` | `REPLACE_WITH_PRIVATE_PRODUCTION_WORKBOOK_ID` | Yes (INC-02); required for standalone scripts, ignored when container-bound |
| `LIVE_SEND_ENABLED` | `false` | `false` | Yes; other supplied values rejected |
| `EMAIL_ENABLED` | `false` | `false` | Yes; other supplied values rejected |
| `SMS_ENABLED` | `false` | `false` | Yes; other supplied values rejected |
| `FEE_AUTO_POST_ENABLED` | `false` | `false` | Yes; other supplied values rejected |
| `DRY_RUN_DEFAULT` | `true` | `true` | Yes; other supplied values rejected |
| `APP_TIME_ZONE` | *(optional, e.g. `America/New_York`)* | *(optional)* | Audit-display and INC-06 scheduling timezone when valid |

Owner placeholders intentionally cannot authorize a request. Substitute the actual owner only in Google project settings. The fixture landlord's `.test` address is not a Google login.

**INC-13 adds no Script Property and no OAuth scope.** Tenant reminder pauses are stored in the workbook `Tenants` tab (`reminders_paused`, `reminders_paused_reason`, `reminders_paused_until`, schema `1.3`), not in Script Properties. The only runtime configuration remains the keys inventoried below. Backup verification uses the existing `BACKUP_FOLDER_ID`; no new secret is introduced.

## Notification settings (INC-06, read-only)

The notification engine reads the workbook `Settings` tab once per preview and never writes it. A live-delivery or auto-post key must be absent or exactly `false` in **both** Script Properties and Settings; a true or malformed value refuses the run. The fixture's synthetic values are shown below.

| Settings key | Accepted value in INC-06 | Effect if unsafe |
|---|---|---|
| `timezone` | Valid IANA zone, e.g. `America/New_York` | Falls back to `APP_TIME_ZONE`, then the script timezone; none valid → `TIME_ZONE_UNAVAILABLE`. |
| `LIVE_SEND_ENABLED`, `EMAIL_ENABLED`, `SMS_ENABLED` | Absent or `false` | `CONFIG_CONFLICT`; run refused. |
| `FEE_AUTO_POST_ENABLED` | Absent or `false` | `CONFIG_CONFLICT`; run refused. |
| `DRY_RUN_DEFAULT` | Absent or `true` | `CONFIG_CONFLICT`; run refused. |
| `REQUIRE_RECONCILIATION_READY` | Absent or `true` | `CONFIG_CONFLICT`; no overdue bypass. |
| `OVERDUE_FEE_ONLY_ENABLED` | Absent or `false` | `CONFIG_CONFLICT`; no fee-only notice. |
| `RUN_WINDOW_LOCAL` | Informational text, e.g. `09:00` | Stored as evidence only; no trigger is installed. |
| `DEFAULT_CURRENCY` | Informational text, e.g. `USD` | Stored as evidence only. |

INC-06 has no enable flag. It never posts a fee and never sends email/SMS. Trigger installation is managed only by the private, owner-gated `src/notifications/TriggerInstaller.gs`; no trigger is installed by deployment, startup, page load or a web RPC. `dailyDispatcher_` and both installer helpers are private and are not reachable through `google.script.run` or the editor's function picker. Installation requires `APP_ENV=DEV`, the dry-run safety flags below and an approved `America/New_York` timezone, and adds only the `script.scriptapp` scope. The standard `clasp run`/API path is unavailable without owner-controlled GCP/OAuth setup. The isolated sandbox S4 run used a temporary owner-gated runner that was deleted after verification, and no trigger is currently installed.

## Email delivery settings (INC-07, implemented; not activated)

INC-07 implements the email gate, passed isolated read-only live verification, and delivered one owner-authorized TEST message in the disposable sandbox on 2026-11-23. It does **not** activate email elsewhere. The committed examples keep `EMAIL_SEND_MODE=DISABLED`; no TEST or LIVE mode is configured in the repository, and the sandbox was returned to `DISABLED` with the kill switch active. Any further real send requires a new owner authorization and, for LIVE, PRE-06 and PRE-09.

**Mode matrix (enforced in code):**

| `APP_ENV` | `EMAIL_SEND_MODE` | Allowed | Scheduled trigger | Owner TEST RPC | Live retry/resolve |
|---|---|---|---|---|---|
| `DEV` | `DISABLED` | Yes | Dry run | No | No |
| `DEV` | `TEST` | Yes | Dry run only | Yes, allowlist only | Verification only |
| `DEV` | `LIVE` | **No** | Refused | No | No |
| `PROD` | `DISABLED` | Yes | Dry run | No | No |
| `PROD` | `TEST` | **No** | Refused | No | No |
| `PROD` | `LIVE` | Only after external approvals | LIVE dispatch | No | Yes |

Every mode also requires exact flag consistency. `DISABLED` requires `EMAIL_ENABLED=false`, `LIVE_SEND_ENABLED=false`, `DRY_RUN_DEFAULT=true`; `TEST` requires `EMAIL_ENABLED=true`, `LIVE_SEND_ENABLED=false`, `DRY_RUN_DEFAULT=true`; `LIVE` requires `EMAIL_ENABLED=true`, `LIVE_SEND_ENABLED=true`, `DRY_RUN_DEFAULT=false`. `SMS_ENABLED` and `FEE_AUTO_POST_ENABLED` must always be `false`; `REQUIRE_RECONCILIATION_READY` must be true/absent; `OVERDUE_FEE_ONLY_ENABLED` must be false/absent. A conflict between Script Properties and the `Settings` tab fails closed.

| Key | Accepted values | Purpose |
|---|---|---|
| `EMAIL_SEND_MODE` | `DISABLED`, `TEST`, `LIVE`; absent = `DISABLED` | Authoritative email mode. |
| `EMAIL_KILL_SWITCH` | `false`; `true` stops email immediately | Emergency stop; checked before every submission and alert. |
| `EMAIL_FROM_NAME` | Approved single-line display name, ≤100 chars | Sender name (TEST/LIVE). |
| `EMAIL_REPLY_TO` | Strict email address; defaults to `ADMIN_EMAIL` | Reply-to. |
| `EMAIL_ALERT_RECIPIENT` | Strict email address; defaults to `ADMIN_EMAIL` | Aggregated operational alerts. |
| `EMAIL_TEST_RECIPIENTS` | 1–3 comma-separated strict addresses (TEST only) | Sole TEST destinations; must not match any tenant contact. |
| `EMAIL_TEST_MAX_PER_DAY` | Integer 1–5; default 5 | Test send cap. |
| `EMAIL_MIN_QUOTA_RESERVE` | Integer ≥2; default 2 | Recipients held back for alerts. |
| `EMAIL_MAX_RECIPIENTS_PER_RUN` | Integer 1–50; default 50 | Batch cap; overflow is held, not sent. |
| `EMAIL_RUN_TIME_BUDGET_MS` | 60000–300000; default 240000 | Reservation cutoff. |
| `EMAIL_SEND_WINDOW_START` / `_END` | `HH:MM` local; start < end | LIVE send window (PRE-08). |
| `EMAIL_SENDER_APPROVED_BY` / `EMAIL_COPY_APPROVED_BY` | Non-empty owner-approved identifier | PRE-06/PRE-09 evidence for LIVE. |
| `EMAIL_PILOT_TENANT_IDS` | 0–5 comma-separated `T-###` | Optional first-live-cycle pilot. |

**Scope change:** `src/appsscript.json` now includes exactly one additional scope, `https://www.googleapis.com/auth/script.send_mail`. No Gmail, URL Fetch, Twilio or API-execution scope is present. The disposable sandbox project was reauthorized for this scope and used it for one authorized TEST message; the accepted DEV and PROD projects have **not** been reauthorized, so any real send there still requires an owner browser consent.

**Kill switch:** set `EMAIL_KILL_SWITCH=true` in Script Properties. The next run records `BLOCKED_KILL_SWITCH`, submits nothing (including the owner alert) and the UI shows a persistent banner. No redeploy is needed. Only `false` is safe; any other value fails configuration validation.

## SMS configuration (INC-08 Step 1, configuration gate only)

INC-08 Step 1 adds a pure, fail-closed SMS configuration gate (`src/notifications/SmsSettings.gs`) and additive health fields. It makes **no network call**, writes no consent, sends no SMS, adds no adapter/dispatcher/RPC/trigger/deployment, and does not change the manifest. In `DISABLED`/absent mode the application behaves exactly as before; SMS stays `DISABLED` and the independent SMS kill switch defaults **ON**.

**Mode matrix (enforced in code):**

| `APP_ENV` | `SMS_SEND_MODE` | Allowed |
|---|---|---|
| `DEV` | `DISABLED` | Yes |
| `DEV` | `TEST` | Yes |
| `DEV` | `LIVE` | **No** |
| `PROD` | `DISABLED` | Yes |
| `PROD` | `TEST` | **No** |
| `PROD` | `LIVE` | Only after external approvals |

Flag consistency: `DISABLED` requires `SMS_ENABLED=false`, `SMS_LIVE_SEND_ENABLED=false`, `SMS_DRY_RUN_DEFAULT=true`; `TEST` requires `SMS_ENABLED=true`, `SMS_LIVE_SEND_ENABLED=false`, `SMS_DRY_RUN_DEFAULT=true`; `LIVE` requires `SMS_ENABLED=true`, `SMS_LIVE_SEND_ENABLED=true`, `SMS_DRY_RUN_DEFAULT=false`. `FEE_AUTO_POST_ENABLED` must always be `false`; `REQUIRE_RECONCILIATION_READY` true/absent; `OVERDUE_FEE_ONLY_ENABLED` false/absent. Email and SMS flags are independent: `SMS_ENABLED` is validated against `SMS_SEND_MODE`, not against the email mode (PD-40). A conflict between Script Properties and the `Settings` tab fails closed.

**Kill switch:** the independent `SMS_KILL_SWITCH` defaults to **ON** when absent; only an explicit `false` permits TEST/LIVE. `DISABLED` is unaffected by the switch (it already sends nothing). No redeploy is needed to stop SMS.

**Key inventory** (all values are strings; no secret is ever returned by configuration or health):

| Key | Accepted values | Required | Purpose |
|---|---|---|---|
| `SMS_SEND_MODE` | `DISABLED`, `TEST`, `LIVE`; absent = `DISABLED` | Yes for INC-08 | Authoritative SMS mode. |
| `SMS_ENABLED` | `false` for `DISABLED`; `true` for `TEST`/`LIVE` | Consistency | Mirrors the SMS mode. |
| `SMS_LIVE_SEND_ENABLED` | `false` for `DISABLED`/`TEST`; `true` for `LIVE` | Consistency | Second live key. |
| `SMS_DRY_RUN_DEFAULT` | `true` for `DISABLED`/`TEST`; `false` for `LIVE` | Consistency | Scheduled dry-run default. |
| `SMS_KILL_SWITCH` | `false` to allow; absent/`true` stops SMS | Yes | Emergency stop; defaults ON. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_MESSAGING_SERVICE_SID` | Non-empty | TEST/LIVE | Credential presence only; the secret is never returned or logged. |
| `TWILIO_FROM` | E.164 | No | Single-sender fallback; refused together with a Messaging Service. |
| `SMS_ALERT_RECIPIENT` | Strict email; defaults to `ADMIN_EMAIL` | TEST/LIVE | Operational alerts. |
| `SMS_TEST_RECIPIENTS` | 1–3 comma-separated E.164 numbers | TEST | Sole TEST destinations; must not match any tenant phone. |
| `SMS_SENDER_APPROVED_BY`, `SMS_COPY_APPROVED_BY`, `SMS_CAMPAIGN_APPROVED_BY` | Non-empty | LIVE | Approval evidence. |
| `SMS_BRAND_CLASS` | `SOLE_PROPRIETOR`, `LOW_VOLUME_STANDARD`, `STANDARD` | LIVE | Must match the EIN/legal-status tree. |
| `SMS_LEGAL_STATUS` | `REGISTERED_ENTITY`, `INDIVIDUAL_SOLE_PROPRIETOR` | LIVE | Used with `SMS_EIN_VERIFIED`. |
| `SMS_EIN_VERIFIED` | `true`/`false` | LIVE | Verification status only; never the EIN. |
| `SMS_EIN_EVIDENCE_REF` | Non-empty when `SMS_EIN_VERIFIED=true` | Conditional | Evidence pointer, not the EIN. |
| `SMS_BUSINESS_NAME`, `SMS_BRAND_APPROVED_AT` | Non-empty | LIVE | Brand identity and approval evidence. |
| `SMS_SEND_WINDOW_START`/`_END` | `HH:MM` local; start < end | LIVE | Send window (recommended 09:00–17:00 `America/New_York`). |
| `SMS_ALLOWED_COUNTRY_CODES` | Comma-separated; default `1` | No | US-only recipient policy. |
| `SMS_PILOT_TENANT_IDS` | 0–5 `T-###` | No | First-live-cycle pilot. |
| `SMS_ENROLLMENT_REQUIRED` | `true`/`false`; default `true` | LIVE | `false` requires `SMS_ENROLLMENT_EXEMPTION_REF` for TEST only; LIVE refuses an exemption. |
| `SMS_REGISTRATION_APPROVED_AT` | Parseable timestamp | LIVE | Provider registration approval evidence. |
| `SMS_REGISTRATION_REFERENCE` | Non-empty | LIVE | Registration evidence pointer; never a credential. |
| `SMS_ACCOUNT_BALANCE_USD` | Decimal ≥ `SMS_MIN_BALANCE_USD` | LIVE | Last owner-verified provider balance. No balance API call is made. |
| `SMS_ACCOUNT_BALANCE_CHECKED_AT` | Parseable timestamp | LIVE | When the balance was verified. |
| `SMS_BALANCE_MAX_AGE_HOURS` | 1–720; default 24 | No | Maximum age of the verified balance before LIVE refuses. |
| `SMS_MIN_BALANCE_USD` | 0–1,000,000; default 5 | No | Minimum verified balance required for LIVE. |
| Per-run/day/month caps, budget, inbound-sync and status-sync keys | Bounded integers/decimals | No | `SMS_MAX_RECIPIENTS_PER_RUN` (≤50), `SMS_MAX_SEGMENTS_PER_RUN` (≤100), `SMS_MAX_RECIPIENTS_PER_DAY` (≤75), `SMS_MAX_SEGMENTS_PER_DAY` (≤150), `SMS_MAX_SEGMENTS_PER_MONTH` (≤450), `SMS_MONTHLY_BUDGET_USD` (≤15.00, default 15.00), `SMS_RUN_TIME_BUDGET_MS`, inbound overlap/page/record/staleness/backfill and status-sync settings. These are the approved operational ceilings; configuration may be set lower but never higher. |

The Twilio adapter, planner, dispatcher and status sync are implemented; `TWILIO_*` values are still validated for presence only and are never returned by configuration or health. **LIVE requires a completed enrollment (`SMS_ENROLLMENT_REQUIRED=true`), registration approval and reference, and a non-stale verified balance at or above `SMS_MIN_BALANCE_USD`; any missing, malformed, future-dated, stale or below-minimum evidence fails closed.** The balance gate is owner-attested: no provider balance call is made. It is a send-path gate: the composed notification preview and the read-only provider status poll skip it so an SMS evidence gap cannot suppress the independent email channel or stop delivery/opt-out reconciliation. Every LIVE SMS send path re-validates the full gate before submission. `getHealth()` adds `smsDeliveryMode`, `smsEnabled`, `smsKillSwitch`, `smsBrandClass`, `smsBrandClassVerified`, `smsRegistrationConfigured`, `smsBalanceConfigured`, `smsConsentSync` (`NOT_CONFIGURED`) and `smsCaps` — none of which contain a secret, an EIN, a SID or a phone number.

**Owner alerts:** a non-`COMPLETE` SMS run (including a configuration-refused run), a failed event, an `UNKNOWN_REVIEW` event, a confirmed provider opt-out, or an opt-out that cannot be applied because the tenant row is duplicated writes one `SMS_OWNER_ALERT` audit row per run (or per affected tenant). Re-emitting the same run or tenant alert is suppressed. Alerts are recorded evidence for the owner dashboard; this application does not send a separate SMS alert message.

**Inbound STOP reconciliation:** a STOP received outside the provider status path is recorded by the owner through the `reconcileSmsStop` RPC with `{ tenant_id, reason, confirmed: true, provider_reference? }`. It is owner-gated, locked, audited as `TENANT_SMS_OPT_OUT_OWNER_RECONCILED`, idempotent and sticky. It records only a masked provider reference and never clears `sms_consent` or changes the phone number. A duplicated `tenant_id` fails closed.

## Future inventory (not read by this skeleton)

Do not create provider credentials for INC-00.

| Key/setting | Placeholder | Location / prerequisite |
|---|---|---|
| `TWILIO_ACCOUNT_SID` | `REPLACE_WITH_TWILIO_ACCOUNT_SID` | Script Properties; INC-08/PRE-07 |
| `TWILIO_AUTH_TOKEN` | `REPLACE_WITH_TWILIO_AUTH_TOKEN` | Secret in Script Properties; INC-08/PRE-07 |
| `TWILIO_MESSAGING_SERVICE_SID` | `REPLACE_WITH_TWILIO_MESSAGING_SERVICE_SID` | Script Properties; approved sender |
| `TWILIO_FROM` (alternative) | `REPLACE_WITH_APPROVED_TWILIO_FROM` | Script Properties; no live number in Git |
| Backup folder | `REPLACE_WITH_PRIVATE_BACKUP_FOLDER_ID` | Owner's restricted Drive; PRE-10 |
| Property timezone/sending window | `REPLACE_WITH_APPROVED_TIME_ZONE_AND_HOUR` | Future nonsecret Settings; PRE-08 |
| Sender/reply details/test recipients | `REPLACE_WITH_APPROVED_CONTACT_SETTINGS` | Future private Settings; PRE-06/PRE-09 |
| Schema version/policies/templates | `REPLACE_WITH_REVIEWED_SETTINGS` | Future structured tabs; no credentials |

The manifest's `America/New_York` matches the fixtures; production timezone remains provisional until PRE-08. No schedule is installed. INC-06 reads the workbook `Settings` tab read-only for the notification preview; it never writes Settings, `RunLog` or `AuditLog` during a preview, and a recorded dry run writes only `RunLog`/`AuditLog`. Fixture safety flags remain unchanged.

Audit Log timestamps are displayed in the application's configured timezone: `APP_TIME_ZONE` when supplied (validated IANA name), otherwise the script timezone from `appsscript.json`, otherwise the workbook timezone. `getAuditLog()` formats only its response; stored `AuditLog.at` values are never rewritten.

Restrict project editors to the owner: trusted editors can access Script Properties. Never place secrets in Sheets, HTML, logs, fixtures, screenshots, or reports. Rotate a disclosed credential and remove it from history before sharing a repository.

## Developer dependency maintenance

The app has no npm runtime dependencies. clasp 3.4.1's current dependency ranges select vulnerable `gaxios`/`zod` versions. The lockfile and `package.json` override them with patched `gaxios` 7.3.1 and `zod` 4.6.6. CLI startup/file-listing checks cover the local path used here; Google synchronization still needs the owner smoke test. Retain these overrides until upstream ranges audit clean. [Google clasp](https://github.com/google/clasp), [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), [glob advisory](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4).
