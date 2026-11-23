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
