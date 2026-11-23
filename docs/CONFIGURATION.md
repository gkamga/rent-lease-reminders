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
