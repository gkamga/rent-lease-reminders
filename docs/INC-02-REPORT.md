# INC-02 deployment verification report

**Date:** 2026-11-20 · **Version:** `0.0.0-inc02` · **Status:** **PARTIALLY DEPLOYED — LIVE RUNTIME VERIFICATION BLOCKED; NOT ACCEPTED**

## 1. Outcome summary

| Required action | Status | Evidence |
|---|---|---|
| Configure `.clasp.dev.json` for the DEV script project | **DONE** | Local target written; ignored by Git (`.gitignore:2`); no ID committed |
| Verify source layout and Apps Script manifest | **DONE** | 11 application files tracked; remote manifest matches local; no fixtures/tests uploaded (§4) |
| Configure DEV Script Properties | **NOT DONE — BLOCKED** | Project Settings shows no properties; exact values/action in §5 |
| Push the application to the DEV project | **DONE** | `clasp push --force`: 11 files at 2026-11-20 21:35 EST |
| Deploy as a web app restricted to the owner | **DONE (configuration)** | Versions 1 and 2 created; version 2 deployment has `access=MYSELF`, `executeAs=USER_DEPLOYING`; API-verified (§4) |
| Verify UI against the synthetic Google Sheet | **BLOCKED — NOT PERFORMED** | Runtime shows **Authorization needed**; owner OAuth consent is outstanding (§6) |
| Verify actual tenant/lease CRUD in Google Sheets | **BLOCKED — NOT PERFORMED** | Same runtime authorization gate; no Sheet write observed (§6, §10) |
| Verify access control, including `Session.getActiveUser()` limitation | **LOCAL PASS; LIVE PENDING** | Code review and unit tests pass; no live second-account observation (§3, §8, §10) |
| Verify signed-out access is denied | **PASS (HTTP evidence)** | Unauthenticated `/exec` request redirects to Google sign-in; no app markers or tenant data (§7) |
| Verify unauthorized-account access is denied | **NOT PERFORMED** | No second Google account was authorized for use; exact action in §8 |
| Run all regression and security tests | **PASS** | 166 Node + 15 Python tests, 0 failures; data validation, security scan, `npm audit` all pass (§9) |
| Review `XFrameOptionsMode.ALLOWALL` | **DONE — REMOVED** | No framing mode set; regression test asserts it (§3.6) |
| Confirm email/SMS delivery disabled | **DONE** | No delivery adapters/triggers; exact-`false` configuration; source scan passes (§3.5) |

**No unperformed live check is marked as passing.** The application is deployed owner-only, but it cannot execute until the owner grants runtime OAuth consent and supplies Script Properties. INC-02 is **not accepted**, and INC-03 must not start.

## 2. Environment and targets

| Item | Observed |
|---|---|
| Deployment tool | `clasp 3.4.1` (locked dependency) |
| clasp authentication | Present in the owner's home-directory OAuth cache; values not read into or written to this repository |
| Authorized account | The landlord owner's Google account (address omitted from Git) |
| DEV Apps Script project | **Rent Lease Manager - DEV** (standalone; script ID recorded only in the ignored local target) |
| DEV workbook selected for data | **Rent_Lease_Synthetic_Data** (Google Sheets import of the synthetic XLSX; workbook ID omitted) |
| Other workbook present | **Lease Manager - DEV** — empty (only `Sheet1`); not a valid data target as-is (§5, F-11) |
| Existing deployment | A pre-existing `@HEAD` web app deployment, already `MYSELF` / `USER_DEPLOYING` |
| NEW verification deployment | Version **2**; `access=MYSELF`, `executeAs=USER_DEPLOYING`; ID/URL recorded in owner-controlled notes, not Git |
| Deployment timestamp | 2026-11-20 21:39 EST (2026-11-21 02:39 UTC) |

### 2.1 Workbook pre-validation

The synthetic XLSX was inspected locally before any Google Sheets write:

- 15/15 canonical tabs defined by [`Schema.gs`](../src/services/Schema.gs) have **exactly matching header rows** in the XLSX (`Landlords`, `Properties`, `Tenants`, `Leases`, `Charges`, `Payments`, `Allocations`, `FeePolicies`, `Reconciliation`, `Holds`, `Templates`, `SendLog`, `RunLog`, `AuditLog`, `Settings`).
- `Tenants` contains 50 records; the `active` column contains **47 boolean TRUE / 3 boolean FALSE** cells. The application handles both boolean `true` and string `'True'`.
- Local validation reports 50 tenants (47 active), 51 leases, 210 charges, 184 payments, 184 allocations, 300 expected notifications.
- The source XLSX contains the canonical tabs plus `START_HERE`, `Unpaid Rent`, and the `Expected*` oracle sheets. The visible Google Sheet tab strip shows `START_HERE` through `SendLog`, with more tabs to the right; the live `verifyTabs()` check is still required.
- **Workbook display caveat:** `START_HERE!B7` uses `=COUNTIF(Tenants!M2:M51,1)`. In the Google Sheets import it displays **0 active tenants** even though the source cells are boolean TRUE. This is consistent with a Google Sheets formula/boolean incompatibility in the overview sheet, not lost data; the app's active filter handles the booleans. Do not treat the `START_HERE` metric as the authoritative count. F-12.

### 2.2 Sharing metadata

Drive metadata (read-only) shows all three Google resources have exactly one permission — the owner — with **no `anyone` and no `domain` permission**:

| Resource | Permissions | Public/domain access |
|---|---|---|
| `Rent_Lease_Synthetic_Data` | 1 user (owner) | none |
| `Lease Manager - DEV` | 1 user (owner) | none |
| `Rent Lease Manager - DEV` script | 1 user (owner) | none |

## 3. Configuration and security review

### 3.1 Deployment manifest

[`src/appsscript.json`](../src/appsscript.json):

```json
"oauthScopes": [
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/script.locale"
],
"webapp": { "access": "MYSELF", "executeAs": "USER_DEPLOYING" }
```

The remote manifest returned by the Apps Script API matches this file exactly. `access: MYSELF` restricts invocation at Google's platform layer; `executeAs: USER_DEPLOYING` runs with the owner's authority. No mail, SMS, external-request, or trigger scopes are requested.

### 3.2 Server-side authorization

Every public RPC entry point reaches `requireOwner_()` directly or through its service function. [`src/security/Auth.gs`](../src/security/Auth.gs) fails closed:

- Reads `ADMIN_EMAIL` from Script Properties and requires a valid email shape.
- Requires **both** `Session.getActiveUser().getEmail()` and `Session.getEffectiveUser().getEmail()` to equal the admin.
- Denies blank, missing, placeholder, malformed, or unavailable identities.
- `doGet()` receives no authority from request parameters and calls `getHealth()` (which authorizes) before rendering.

### 3.3 `getEffectiveUser()` is not treated as the visitor

In an execute-as-owner web app, `getEffectiveUser()` is always the owner, while `getActiveUser().getEmail()` is normally blank for visitors other than the developer. The implementation therefore cannot authorize on the effective identity alone:

```js
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin)
    || !activeEmail || activeEmail !== admin || effectiveEmail !== admin) {
  throw new Error('Access denied.');
}
```

Local tests cover active blank + effective owner (denied), active non-owner + effective owner (denied), and active owner + effective non-owner/blank (denied). **Live observation with a real second account remains pending.**

### 3.4 Workbook resolution

[`src/services/Storage.gs`](../src/services/Storage.gs) resolves the target in this order:

1. Active spreadsheet, when container-bound.
2. `SpreadsheetApp.openById(SHEET_ID)` for a standalone script.
3. A clear fail-closed error when `SHEET_ID` is missing or still a `REPLACE_WITH_` placeholder.

The script is standalone, so **`SHEET_ID` is mandatory**. It is currently absent (§5).

### 3.5 Delivery and scheduling

- No `MailApp`, `GmailApp`, `UrlFetchApp`, or `ScriptApp` usage exists in `src/`.
- `parseFoundationConfig_()` rejects `LIVE_SEND_ENABLED`, `EMAIL_ENABLED`, `SMS_ENABLED`, or `FEE_AUTO_POST_ENABLED` unless the supplied value is exactly `"false"`; `DRY_RUN_DEFAULT` must be exactly `"true"`.
- No triggers are installed by the code.
- Confirmed by source scan and by tests that fail on privileged service access.

### 3.6 Framing and client rendering

- `doGet()` does not set a framing mode; Apps Script's default framing policy applies.
- The UI health JSON uses the script-safe `<?!= ... ?>` scriptlet with `<` escaped to `<`. A test renders the block and compiles it.
- The UI escapes user-supplied values with `escapeHtml()`.

### 3.7 Script Properties status

The owner's **Project Settings → Script Properties** page was inspected read-only. It contains **no property rows** — only the **Add script property** control. Therefore:

- `APP_ENV` is absent → configuration fails closed.
- `ADMIN_EMAIL` is absent → `requireOwner_()` can never authorize.
- `SHEET_ID` is absent → the standalone workbook resolver fails closed.
- All delivery flags are absent → the documented disabled defaults apply, but the app still cannot render.

This is a deployment blocker, not an authorization weakening opportunity. See §5 for the exact values.

## 4. Deployment record

### 4.1 Local target

`.clasp.dev.json` was created with `rootDir: "src"` and the DEV script ID. It is matched by `.gitignore:2` (`git check-ignore` confirms), and `git grep` finds no script ID, Sheet ID, deployment ID, owner email, or OAuth value in tracked files.

`clasp show-file-status` tracked only application files:

```
src/appsscript.json
src/Code.gs
src/security/Auth.gs
src/config/Config.gs
src/services/Import.gs
src/services/Backup.gs
src/services/Schema.gs
src/services/Storage.gs
src/ui/Index.html
src/services/TenantLease.gs
src/services/Validation.gs
```

Untracked and not uploaded: `src/integrations/`, `src/notifications/`, `src/services/.gitkeep`. No fixtures, tests, examples, or credentials were uploaded.

### 4.2 Push

The first `clasp push` reported `Skipping push.`; `clasp push --force` then pushed **11 files** at 2026-11-20 21:35 EST. The remote file list returned by the Apps Script API matches the local application layout:

```
appsscript (JSON), Code, config/Config, security/Auth,
services/{Backup,Import,Schema,Storage,TenantLease,Validation}, ui/Index (HTML)
```

### 4.3 Version and web-app deployment

- `create-version` created version **1**.
- `create-deployment` created the immutable verification deployment at version **2**, description `INC-02 tenant and lease management`.
- The project now has versions 1 and 2.
- The project also retains the pre-existing `@HEAD` deployment. Both deployments report:

```json
{ "access": "MYSELF", "executeAs": "USER_DEPLOYING" }
```

- The versioned deployment is the verification target. Its ID and `/exec` URL are intentionally **not** recorded in Git.

Owner-only enforcement was exercised for signed-out requests (§7). The deployment has not yet executed application code because runtime consent is outstanding (§6).

## 5. Script Properties — not configured; exact owner action

The settings page currently shows only **Add script property**. Add these eight string properties in **Project Settings → Script Properties**:

| Key | Value to enter | Notes |
|---|---|---|
| `APP_ENV` | `DEV` | Required; only `DEV`/`PROD` accepted |
| `ADMIN_EMAIL` | *the owner's real Google account* | Must exactly match the signing-in owner; do not commit it |
| `SHEET_ID` | *the ID of **Rent_Lease_Synthetic_Data*** | Not the empty `Lease Manager - DEV` workbook; do not commit it |
| `LIVE_SEND_ENABLED` | `false` | Exact string; any other value fails closed |
| `EMAIL_ENABLED` | `false` | Exact string |
| `SMS_ENABLED` | `false` | Exact string |
| `FEE_AUTO_POST_ENABLED` | `false` | Exact string |
| `DRY_RUN_DEFAULT` | `true` | Exact string |

Use [`config/dev.script-properties.json.example`](../config/dev.script-properties.json.example) as the key inventory; substitute the two values only in Google's settings, never in Git.

**Workbook choice:** use `Rent_Lease_Synthetic_Data` because it contains the canonical tabs and synthetic rows. `Lease Manager - DEV` is currently empty. If the owner intends to use `Lease Manager - DEV`, import the canonical CSV/XLSX data into it first and re-run `verifyTabs()`; otherwise it will produce empty lists or header errors.

After setting properties, run **`verifyTabs()`** once from the Apps Script editor. Expected result: every canonical tab exists with no header mismatches. The local XLSX comparison is 15/15 exactly matching; this live check has not been performed. If any tab has mismatches, stop and reconcile before any write.

## 6. Live runtime verification is blocked by owner OAuth consent

Opening the versioned `/exec` URL in the owner's Chrome session shows:

1. **Authorization needed** (Apps Script), then
2. Google's standard **"Google hasn't verified this app"** consent warning for the unverified DEV project.

The app requests the four manifest scopes in §3.1, including `spreadsheets` and `drive.file`. This is expected for an unverified development app, but it is an owner-only consent action. **No consent click, security-warning bypass, scope reduction, or access broadening was performed by this verification.**

Until the owner grants consent, `doGet()` does not execute. Consequently the following remain unverified:

- Health banner values (`0.0.0-inc02`, `DEV`, dry run, email/SMS disabled).
- Tenant list/search/filter and the active/inactive counts.
- Tenant create/edit/deactivate and lease create/edit flows.
- Google Sheets persistence of created/edited rows.
- Audit-log rows for mutations.
- Any live behavior of `Session.getActiveUser()` with the owner or a second account.

## 7. Signed-out access denial — observed

An unauthenticated GET to the versioned `/exec` URL (no cookies, no bearer token) followed Google's redirect chain and ended at:

```
https://accounts.google.com/v3/signin/identifier?...continue=<the /exec URL>...
<title>Sign in - Google Accounts</title>
```

The response contained **zero** matches for the app title, version string, `tenant_id`, or `lease_id`. This is platform-layer denial before application code, consistent with `access: MYSELF`.

The owner should still confirm the same behavior in a browser private window as part of the final acceptance record.

## 8. Unauthorized-account denial — not performed

No second Google account was authorized for this verification. The machine has several Chrome profiles belonging to other people; those sessions were **not used**, because using someone else's authenticated account is outside the scope of this task.

Exact owner action:

1. Open a private/incognito window and sign in with a **non-owner** Google account (not a profile belonging to another person without their consent).
2. Open the same versioned `/exec` URL.
3. Expected: Google denies access at the platform layer; no application or tenant data appears.
4. If access is ever intentionally broadened, the server must still return `Access denied.` and no data. Do not broaden `webapp.access` to make this test pass.

This check remains **NOT PERFORMED** and must not be recorded as passing until observed.

## 9. Regression and security tests

Executed after the deployment changes, with exit code 0:

| Check | Result |
|---|---|
| `npm run lint` | **PASS** — ESLint clean; Python syntax PASS |
| `npm test` | **PASS** — 166 Node tests, 0 failures; 15 Python tests, 0 failures (181 total) |
| `npm run validate:data` | **PASS** — 50 tenants (47 active), 51 leases, 210 charges, 184 payments, 184 allocations, 300 expected notifications |
| `npm run security:scan` | **PASS** — 79 files; protected fixtures unchanged |
| `npm audit --audit-level=high` | **PASS** — 0 vulnerabilities |
| XLSX header comparison | **PASS** — 15/15 canonical tabs match `Schema.gs` exactly |

Relevant local coverage:

- Tenant CRUD: list/search/filter, create, update, deactivate, validation, duplicate property/unit detection.
- Lease CRUD: list/filter, create, edit, overlap detection, tenant-reference validation.
- Synthetic data: list counts, decorated active leases, tenant detail, balances, reconciliation.
- Authorization: blank/other active identity denied; effective-only owner denied; owner page evaluates only after authorization.
- Rendering: scriptlet escaping and compiled inline script block.
- Storage: bound-workbook precedence, standalone `SHEET_ID`, missing/placeholder `SHEET_ID` fail-closed.
- Delivery: no privileged mail/SMS/external-request/trigger calls.

**What these tests prove:** request authorization logic, CRUD/data validation in the fake Apps Script runtime, fixture integrity, schema/header compatibility, and absence of delivery calls.

**What they do not prove:** Google OAuth consent, platform access enforcement for a second account, live Google Sheets reads/writes, the deployed page rendering, or live `Session` identity behavior.

## 10. Live verification record

| Check | Result | Evidence |
|---|---|---|
| Owner opens versioned `/exec` URL | **BLOCKED** | `Authorization needed` / unverified-app consent screen (§6) |
| Version/environment/dry-run/disabled flags visible | **NOT PERFORMED** | Application code has not executed |
| Tenant list/search/create/edit/deactivate in browser | **NOT PERFORMED** | Same gate |
| Lease create/edit/filter in browser | **NOT PERFORMED** | Same gate |
| Created/edited rows persist in Google Sheets | **NOT PERFORMED** | Same gate; no Sheet write observed |
| Audit rows written for mutations | **NOT PERFORMED** | Same gate |
| Signed-out private window denied | **PASS (HTTP)** | Redirect to Google sign-in; no app/tenant markers (§7) |
| Different Google account denied | **NOT PERFORMED** | No authorized second account (§8) |
| Server denies effective-only identity | **PASS locally / PENDING live** | Unit tests + code review (§3.3) |
| No email/SMS sent | **PASS locally** | No adapters/triggers; configuration tests |
| Script Properties present and correct | **NO** | Settings page empty (§5) |
| Owner-only deployment settings | **PASS (configuration)** | API reports `MYSELF` / `USER_DEPLOYING` (§4.3) |

## 11. Security findings

| ID | Finding | Severity | Status |
|---|---|---|---|
| F-01 | `XFrameOptionsMode.ALLOWALL` widened framing with no documented requirement | Medium | **Fixed** — removed; regression test added |
| F-02 | Standalone deployment ignored `SHEET_ID`, so it could not open its workbook | High (deployment) | **Fixed** — `getWorkbook_()` with fail-closed validation |
| F-03 | Authorization could have relied on the owner's effective identity | High if present | **Verified correct locally** — active and effective must both match; tests cover execute-as-owner. Live second-account observation pending |
| F-04 | Health JSON in the UI `<script>` block was HTML-escaped, breaking the deployed page | High (availability) | **Fixed** — script-safe scriptlet + render test |
| F-05 | Accidental live delivery/fee enablement | High | **Mitigated** — exact-`false` flags, no adapters/triggers |
| F-06 | Credentials or identities in repository | High | **No evidence found** — `.clasp.dev.json` ignored; `git grep` finds no IDs/emails; security scan passes |
| F-07 | Nested lock acquisition in `recordAudit_()` can release the script lock before the outer block returns | Low | **Residual** — callers write audit last; revisit before INC-03 concurrent financial writes |
| F-08 | PRE-01 original spreadsheet still unavailable | High (production readiness) | **Open** — production mapping remains blocked; synthetic-only work continues |
| F-09 | DEV Script Properties are absent, so the deployed app fails closed and cannot render | High (deployment) | **Open** — exact values/action in §5 |
| F-10 | Runtime OAuth consent for the DEV web app is not granted | High (deployment) | **Open** — owner must authorize the four manifest scopes (§6); do not bypass the warning |
| F-11 | The empty `Lease Manager - DEV` workbook could be mistaken for the data target | Low/Medium (configuration) | **Open** — use `Rent_Lease_Synthetic_Data` or import canonical data first (§5) |
| F-12 | `START_HERE!B7` displays 0 active tenants in Google Sheets because `COUNTIF(...,1)` does not count boolean TRUE cells | Low (display only) | **Open/known** — app handles booleans; workbook formula needs correction or the app filter is authoritative (§2.1) |

No credentials or tenant data were written to Git, and account details were kept out of this report. All Google resource permissions are owner-only (§2.2).

## 12. Exact actions required from the owner

Perform these in the owner's Google account. Do not put real emails, Sheet IDs, script IDs, deployment URLs, or OAuth caches in Git or this report.

1. **Grant runtime consent.** In the open Apps Script authorization tab (or reopen the versioned `/exec` URL), review the four scopes and complete Google's consent flow. The "unverified app" warning is expected for this private DEV project. Do not reduce scopes or broaden web-app access to avoid it.
2. **Set the eight Script Properties** listed in §5, using the owner email and the `Rent_Lease_Synthetic_Data` workbook ID.
3. **Verify the workbook headers.** In the Apps Script editor run `verifyTabs()` once. Stop if any canonical tab reports a mismatch. Do not run import or any write against the empty `Lease Manager - DEV` workbook or a real landlord workbook.
4. **Open the versioned `/exec` URL** while signed in as the owner. Confirm version `0.0.0-inc02`, `DEV`, dry run, email/SMS disabled, and no identity/ID leakage.
5. **Verify the tenant and lease screens.** Confirm the synthetic counts (50 tenants; the active filter should show 47; 51 leases). Exercise search, property/status filters, and detail views.
6. **Verify CRUD and persistence.** Create a clearly marked synthetic tenant and lease, edit one field on each, deactivate the tenant, and confirm the rows and `TENANT_CREATED` / `TENANT_UPDATED` / `TENANT_DEACTIVATED` / `LEASE_CREATED` / `LEASE_UPDATED` audit entries in the Google Sheet.
7. **Verify signed-out denial in a private window.** Confirm Google's login/access denial and no application or tenant data.
8. **Verify unauthorized-account denial.** Use a non-owner Google account you are authorized to use. Confirm platform denial and no data. Do not broaden access to pass this test.
9. **Record evidence outside Git** (screenshots/logs in owner-controlled notes), then add the observed results, deployment version, and date to this report. Do not include emails, IDs, or tenant data.

## 13. Outstanding limitations and acceptance

- The application is **pushed and deployed owner-only**, but **runtime verification is blocked** at owner OAuth consent and missing Script Properties.
- Live UI, Google Sheets persistence, audit writes, and second-account denial remain unverified.
- The signed-out check passed via unauthenticated HTTP, not via a browser private window; the owner should still confirm it in a browser.
- The `START_HERE` overview's active-count formula displays 0; this is a workbook display issue, not evidence of data loss.
- PRE-01 (original source spreadsheet) is still unavailable; no production mapping is claimed.
- No pagination (acceptable at ~50 tenants), no bulk operations, no renewal workflow, and no export/import UI.
- Backup is manual; there is no scheduled backup/trigger (PRE-10).
- F-07 lock nesting is a low-severity residual to revisit before INC-03 concurrent financial writes.

## 14. Acceptance recommendation

**Do not accept INC-02 as deployment-verified, and do not start INC-03.**

The code is deployed owner-only and the local implementation/regression suite passes. Acceptance requires the owner to complete steps 1–9 in §12 and record live evidence here. Specifically, acceptance needs:

1. Runtime OAuth consent.
2. The eight Script Properties.
3. `verifyTabs()` with no mismatches.
4. Owner-only UI health and synthetic tenant/lease screens.
5. Tenant and lease CRUD persistence plus audit rows.
6. Signed-out browser denial.
7. Unauthorized-account denial.
8. A final report update with the actual observed results.

Until then, INC-02 remains **NOT ACCEPTED**.
