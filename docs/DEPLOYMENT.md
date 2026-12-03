# INC-00 deployment and access checks

These are owner procedures. Automated tests run locally without Google credentials. `npm run check` performs no deployment, workbook migration, or messaging.

## Prepare DEV

1. Select the landlord's permanent Google owner account. Create distinct DEV/PROD Apps Script projects and identify separate private workbooks. Keep PROD unused for foundation verification. This skeleton needs no separate Cloud project or additional infrastructure.
2. If required by clasp, enable the Apps Script API in the owner's [Apps Script user settings](https://script.google.com/home/usersettings). Install locked dependencies using `npm ci --ignore-scripts`; run `npm run prepare` in the Git checkout.
3. Run `node_modules/.bin/clasp login` as that owner. The OAuth cache stays out of Git; do not paste it into reports. Developer-tooling login scopes are separate from web-app runtime scopes.
4. Copy `.clasp.json.example` to `.clasp.dev.json`, and `.clasp.prod.json.example` to `.clasp.prod.json`. Substitute the corresponding **distinct** script IDs. Leave `rootDir=src`; avoid a shared default `.clasp.json`.
5. Set DEV Script Properties using `config/dev.script-properties.json.example`: `APP_ENV=DEV`, actual owner `ADMIN_EMAIL`, `SHEET_ID` set to the private DEV workbook ID (required for a standalone script; ignored when the script is container-bound), exact strings `LIVE_SEND_ENABLED=false`, `EMAIL_ENABLED=false`, `SMS_ENABLED=false`, `FEE_AUTO_POST_ENABLED=false`, `DRY_RUN_DEFAULT=true`. No Twilio credentials are needed. Verify the synthetic workbook's headers with `verifyTabs()` before testing reads/writes.
6. Run `npm run check` and `npm audit --audit-level=high`. Inspect `npm run clasp:dev -- show-file-status`: only `appsscript.json`, `.gs`, and `.html` application files from `src` may upload. No fixtures, tests, examples, or credentials. Paths are relative to `src`; the template name is `ui/Index`.
7. Run `npm run clasp:dev -- push` after checking the target. clasp push replaces that DEV project's source.

## Versioned DEV web app

The manifest sets `webapp.access=MYSELF` and `executeAs=USER_DEPLOYING`. Also verify the actual deployment dialog: **Execute as: Me** (configured landlord owner), **Who has access: Only myself**. Never broaden access to work around an identity error. Runtime requests `userinfo.email`, `spreadsheets`, `drive.file`, `script.locale`, and `script.scriptapp` (private trigger management only); no mail, SMS, external-request, Drive-wide, or API-execution scopes. Deploying the I6-09 change requires owner reauthorization for `script.scriptapp`; a bearer-token call cannot supply that consent. The application does not widen iframe framing (`XFrameOptionsMode.ALLOWALL` was removed; Apps Script's default applies). [Google manifest reference](https://developers.google.com/apps-script/manifest/web-app-api-executable)

```bash
npm run clasp:dev -- create-deployment --description "INC-00 foundation"
npm run clasp:dev -- list-deployments
```

Alternatively use **Deploy → New deployment → Web app** in the Apps Script editor, verifying the same settings. Record the version and private URL in owner-controlled notes outside Git. A `/dev` URL is editor-only and follows saved code; use the versioned `/exec` URL for deployment access tests. [Google web-app guide](https://developers.google.com/apps-script/guides/web)

## Required access smoke test before production

| Caller/condition | Required result |
|---|---|
| Signed-in owner | Landing page shows `0.0.0-inc00`, `DEV`, dry run, and disabled email/SMS |
| Signed-out private window | Google login/access denial; no application or tenant data |
| Different Google account | Access denied; no application or tenant data |
| Blank/unavailable active identity | Server denies access; effective owner alone is insufficient |
| Missing admin or invalid environment | Fail closed; no landing page or data |
| Delivery/automatic-fee flag changed to `true` | Configuration rejected; no provider call |
| Project triggers | None installed by INC-00 |
| Health/RPC response | Only status/version/environment/disabled flags; no identities, IDs, properties, or secrets |

Local tests exercise both public endpoints with fake identities/configuration and fakes that fail on any Sheet/mail/SMS/trigger/Drive access. They do not establish Google-hosted access control. Record real owner/signed-out/second-account evidence in the readiness record before production. Those external checks remain pending.

## INC-07 email scope and readiness gate (not activated)

INC-07 implementation is committed, was isolated-live verified read-only, and delivered one owner-authorized TEST message in the disposable sandbox on 2026-11-23. **No DEV or PROD deployment, no production trigger and no production email send exists.** The sandbox was restored to `DISABLED` with the kill switch active. A temporary, owner-only versioned deployment in the synthetic sandbox was used for verification and then deleted; its `/exec` returns 404.

The manifest requests exactly one new runtime scope: `https://www.googleapis.com/auth/script.send_mail`. It was consented to in the disposable sandbox only. Before any authorized send in DEV or PROD the owner must:

1. Review the consent screen showing permission to send email as the owner.
2. Reauthorize the DEV/PROD project after the manifest push.
3. Confirm `EMAIL_SEND_MODE=DISABLED` and `EMAIL_KILL_SWITCH=false` remain the committed state.
4. Confirm no production trigger is installed and `getHealth().deliveryMode` reports `DISABLED`.

A time-driven trigger installed before reauthorization may fail; after reauthorization, verify any trigger with a manually authorized run before relying on a schedule. Do not install a production trigger during INC-07.

**Read-only live acceptance gate (separate authorization required):**

| Check | Pass condition |
|---|---|
| Health | `deliveryMode=DISABLED`, `emailEnabled=false`, `smsEnabled=false`, dry run true |
| Manifest | Exactly the accepted scopes plus `script.send_mail`; `members: []`; `access=MYSELF`; no `executionApi` |
| Workbook | `SendLog` row count and financial tabs unchanged |
| Trigger | None installed; no scheduler evidence |
| Delivery panel | Mode badge `DISABLED`; no TEST/LIVE controls active; no raw addresses |
| Mail | No provider call or message exists |

Any real TEST-mode email remains blocked until a separate owner authorization names the testers, notice types, maximum messages and time window (ELIVE-01–ELIVE-12 in the plan). LIVE remains blocked by PRE-02/03/05/06/08/09, the legal/consent review and the GCP/OAuth scheduling prerequisite.

## PROD and rollback

PROD has a distinct project/workbook and properties with `APP_ENV=PROD`; all delivery flags remain disabled. `npm run clasp:prod -- <command>` selects its local config. Do not deploy PROD during INC-00. Production cutover requires later increments and PRE approvals.

For DEV rollback, list versions with `npm run clasp:dev -- list-versions`, then run `npm run clasp:dev -- create-deployment --deploymentId REPLACE_WITH_DEV_DEPLOYMENT_ID --versionNumber REPLACE_WITH_PREVIOUS_VERSION`. Verify owner-only settings again. If no prior version exists, archive/delete the DEV deployment in the editor. INC-00 changes no workbook and installs no triggers, so no data migration/restore is needed. Workbook backup/migration starts in INC-01.

**INC-13 schema 1.3:** the three additive `Tenants` pause columns precede `updated_at`, and the application writes rows in canonical schema order. A pre-1.3 build must not write a migrated `Tenants` tab. Prefer a forward-fix; otherwise restore the pre-migration workbook backup or remove the three `reminders_paused*` columns from the header and every row before redeploying. Keep delivery `DISABLED` and suspend tenant/lease mutations until a save round-trip and `verifyTabs()` are clean. Full procedure: `docs/INC-13-REPORT.md` §3.
