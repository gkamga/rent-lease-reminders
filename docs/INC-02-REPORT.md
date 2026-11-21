# INC-02 deployment verification report

**Date:** 2026-11-20 · **Version:** `0.0.0-inc02` · **Deployment:** version **3** · **Status:** **LIVE VERIFICATION FAILED — NOT ACCEPTED**

## 1. Outcome summary

| Required action | Status | Evidence |
|---|---|---|
| Push the accepted commit to GitHub | **PASS** | Accepted implementation commit `76875ca` pushed to `origin/main`; this report is a subsequent docs-only commit |
| Confirm DEV workbook and Apps Script configuration | **PASS (behavioral)** | Live app read the synthetic workbook: 50 tenants, 51 leases, 12 properties; `verifyTabs()` 15/15 exact (§3.3) |
| Push corrected source to DEV Apps Script | **PASS** | 12 files pushed; remote content byte-for-byte matches the commit (§3.1) |
| Update the DEV web-app deployment | **PASS** | Version **3** created; existing versioned deployment redeployed to `@3`; `access=MYSELF`, `executeAs=USER_DEPLOYING` (§3.1) |
| Test all three tenant filters against the 50 synthetic tenants | **PASS** | UI and RPC: All **50**, Active **47**, Inactive **3**; legacy `inactiveOnly` also **3**; search works (§3.4) |
| Verify Audit Log timestamps in America/New_York | **PASS** | New live entries display **11/20/2026 10:40–10:44 PM ET**; UTC would be 11/21 03:40–03:44 AM (§3.5) |
| Test tenant and lease creation, editing, persistence | **FAIL** | Tenant CRUD passed via UI; lease CRUD via RPC persisted, but the first successful lease write broke `listLeases` and `listTenants`; UI lease creation is blocked by an empty tenant dropdown (§4) |
| Confirm owner-only access; signed-out denial | **PASS (signed-out)** | Unauthenticated `/exec` → HTTP 302 to `accounts.google.com`, zero app markers (§3.7) |
| Confirm unauthorized-account denial | **NOT PERFORMED** | No second authorized account was used; exact owner action in §6 |
| Confirm email/SMS delivery remains disabled | **PASS** | Live health flags all `false`; no mail/SMS/fetch/trigger APIs in source; no message observed (§3.8) |
| Final regression and security checks | **PASS** | 183 Node + 15 Python tests, lint, data validation, 81-file security scan, `npm audit` 0 vulnerabilities (§5) |

**The deployment is live and owner-only, but INC-02 is not accepted.** Two blocking defects were found, and the synthetic DEV workbook now contains verification rows plus date cells that the deployed code cannot read back (§4, §6). INC-03 must not start.

## 2. Verification method and boundaries

- Live UI checks ran in headless Chrome against the owner-only version-3 `/exec` URL, authenticated with the owner's **existing clasp OAuth session** (the token was refreshed locally and attached to the browser context). No consent screen was clicked, no scope was reduced, and no access was broadened.
- Signed-out denial was checked with an unauthenticated HTTP request, with cookies and bearer credentials absent.
- A second Google account was **not** used. No profile or session belonging to another person was accessed.
- The owner email, workbook ID, script ID, deployment ID/URL, and OAuth values are intentionally omitted from this report and from Git.
- Screenshots and JSON evidence live outside Git in owner-controlled temporary notes.

## 3. Verified live evidence

### 3.1 Repository, source, and deployment

| Item | Observed |
|---|---|
| GitHub `origin/main` | Accepted implementation commit `76875ca`, pushed; this report is a later docs-only commit |
| Working tree | Clean at deployment time; only this report changed afterward |
| DEV project files | 12 application files; no fixtures, tests, examples, or credentials |
| Remote vs. commit | 12/12 files byte-for-byte identical (line endings normalized) |
| Deployment | Version **3**, description `INC-02 tenant and lease management` |
| Web-app entry point | `access=MYSELF`, `executeAs=USER_DEPLOYING` (API-verified) |
| Other deployment | Pre-existing `@HEAD`, also owner-only |

A temporary read-only diagnostic was added to `@HEAD` to resolve exact row IDs, then removed. The project was re-pushed clean and re-verified at 12 files; **version 3 was never rebuilt**, so it still contains exactly the accepted source.

### 3.2 Runtime consent and Script Properties

`doGet()` executed successfully as the owner, which proves runtime OAuth consent is now granted and the required properties are present. `getHealth()` returned:

```json
{ "status": "OK", "version": "0.0.0-inc02", "environment": "DEV",
  "dryRun": true, "liveSendEnabled": false, "emailEnabled": false, "smsEnabled": false }
```

The owner's `ADMIN_EMAIL` must match the active and effective identities, or `requireOwner_()` would have thrown. `APP_ENV=DEV` and the disabled delivery flags are also validated by configuration parsing. `SHEET_ID` resolved to the synthetic workbook because live reads returned the synthetic dataset below.

### 3.3 Workbook and tabs

- `verifyTabs()`: **15/15 canonical tabs exist**, with **no header mismatches**.
- Tenant read: **50** rows; **47 active**, **3 inactive**.
- Lease read: **51** rows. Properties: **12**.
- Synthetic-data check: 48 of 50 tenant emails use the reserved `rent-fixture.test` domain; 2 are blank. This is the synthetic workbook, not a real landlord workbook.
- The empty `Lease Manager - DEV` workbook was not used.

### 3.4 Tenant filters (the three-state fix)

Live UI row counts and RPC counts agree:

| Filter | UI rows | RPC `totalCount` | RPC `activeStatus` |
|---|---:|---:|---|
| All tenants | **50** | **50** | `all` |
| Active only (default) | **47** | **47** | `active` |
| Inactive only | **3** | **3** | `inactive` |

- Legacy `inactiveOnly: true` returns **3**, not all 50.
- Search `T-001` returns **1**.
- An unknown status falls back to `all` (local regression test).

### 3.5 Audit Log timestamps in America/New_York

Existing fixture entries render as formatted wall-clock values. The five audit rows created by this verification render as:

| Audit ID | Action | Displayed `at` |
|---|---|---|
| `AUD-00198` | `TENANT_CREATED` | `11/20/2026, 10:40 PM` |
| `AUD-00199` | `TENANT_UPDATED` | `11/20/2026, 10:42 PM` |
| `AUD-00200` | `LEASE_CREATED` | `11/20/2026, 10:43 PM` |
| `AUD-00201` | `LEASE_UPDATED` | `11/20/2026, 10:43 PM` |
| `AUD-00202` | `TENANT_DEACTIVATED` | `11/20/2026, 10:44 PM` |

The wall clock at verification was **11:01 PM ET** (04:01 UTC on 11/21). A UTC-rendered value would have shown **03:40–03:44 AM on 11/21**; the observed values are the correct America/New_York instants. The timestamp fix is verified live.

### 3.6 Tenant and lease CRUD

| Step | Result |
|---|---|
| Create tenant through the real UI | **PASS** — marker tenant `T-051` created with the verification prefix |
| Edit tenant through the real UI | **PASS** — unit field updated; `TENANT_UPDATED` recorded |
| Deactivate tenant through server RPC | **PASS** — `active=false`; `TENANT_DEACTIVATED` recorded |
| Create lease through the UI | **BLOCKED** — lease tenant dropdown is empty (§4.2) |
| Create lease through server RPC | **PASS (write)** — `L-052` persisted; `LEASE_CREATED` recorded |
| Edit lease through server RPC | **PASS (write)** — rent changed to 255000; `LEASE_UPDATED` recorded |
| Read the workbook back after the lease write | **FAIL** — `listLeases` throws; tenant/lease single-record reads return null (§4.1) |
| Persistence | **Rows persisted** — diagnostic read found 51 tenants, 52 leases, 202 audit rows (baseline 50/51/197) |

The writes did reach Google Sheets. The failure is in the read path after the write, not in persistence.

### 3.7 Access control

| Check | Result |
|---|---|
| Signed-out `/exec` | **PASS** — HTTP 302 to `accounts.google.com/ServiceLogin`; body contains no app title, version, `tenant_id`, or `lease_id` |
| Owner access via owner-only deployment | **PASS** — owner token rendered the app and executed RPCs |
| Unauthorized second Google account | **NOT PERFORMED** — owner action in §6 |
| Server-side active + effective identity check | **PASS locally** — 183-test suite; live path also exercised |
| Deployment permissions | **PASS** — `MYSELF` / `USER_DEPLOYING`; not weakened |

### 3.8 Delivery disabled

- Live health: `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false`, `dryRun=true`.
- Source scan: no `MailApp`, `GmailApp`, `UrlFetchApp`, or `ScriptApp` usage; no triggers installed by the code.
- No email or SMS was sent during verification.

## 4. Blocking defects found

### 4.1 B-01 — Date values from Google Sheets break tenant and lease reads (P0)

**Symptom.** Immediately after `saveLease` succeeded, the live app failed to read its own data:

- `listLeases({})` → `TypeError: (b.start_date || "").localeCompare is not a function`
- `listTenants({activeStatus:'all'})` → success handler receives `null`
- `getTenant('T-051')`, `getLease('L-052')` → `null`
- UI tenant count: **0 rows** (no error shown); UI lease screen: error text above.

**Cause.** `setRows_()` clears the tab and writes values with `setValues()`. Google Sheets parses date-only strings such as `2027-01-01` into real Date values. On read, `getRows_()` returns Date objects. `listLeases_()` then calls `localeCompare` on a Date, and the decorated tenant/lease results contain Date objects that do not survive the `google.script.run` return path as usable values.

**Live diagnostic.** The Leases tab has **52 Date cells in `start_date` and 52 in `end_date`** (all data rows). `updated_at` and `AuditLog.at` remained strings. The defect is reproducible on the first successful tenant or lease save, because both paths rewrite the entire tab.

**Impact.** A single save can make the tenant and lease screens unusable. This is a data-integrity/availability blocker, not a display nit. Local tests missed it because the fake Sheets runtime preserves strings.

**Required fix.** Normalize date and timestamp values on read (for example, in `getRows_()` per schema column: date-only → `yyyy-MM-dd`; timestamps → ISO), and/or write date columns in a format Sheets keeps as text. Add a regression test where the fake runtime returns Date objects for `start_date`/`end_date`/`updated_at`.

### 4.2 B-02 — Lease tenant dropdown is never populated (P1)

**Symptom.** On the live Leases page and in the Add Lease dialog, `#lf-tenant` contains only the placeholder `Select tenant…`. Lease creation and lease editing cannot select a tenant; the form would stop at “Tenant is required.”

**Cause.** `populatePropertySelectors()` calls `loadTenantSelectors()`, but it runs during `loadProperties()` **before** `loadTenants()` fills `state.tenants`. No later code refreshes the lease tenant selector. The live probe confirmed 47 tenants in the table but 1 option in the lease dropdown.

**Required fix.** Populate the lease selector from an unfiltered tenant list (for example, call `listTenants({activeStatus:'all'})` during init and pass that list to `loadTenantSelectors()`), and refresh it after a tenant is created. Add a UI regression test asserting the selector has one option per tenant.

## 5. Regression and security results

Executed after the deployment and live work, exit code 0:

| Check | Result |
|---|---|
| `npm run lint` | **PASS** — ESLint clean; Python syntax PASS (6 files) |
| `npm test` | **PASS** — 183 Node tests, 0 failures; 15 Python tests, 0 failures |
| `npm run validate:data` | **PASS** — 50 tenants (47 active), 51 leases, 210 charges, 184 payments, 184 allocations, 300 expected notifications |
| `npm run security:scan` | **PASS** — 81 files; protected fixtures unchanged |
| `npm audit --audit-level=high` | **PASS** — 0 vulnerabilities |

These tests cover the intended logic, fixture integrity, schema/header compatibility, authorization, and absence of delivery calls. They **do not** model Google Sheets returning Date objects, which is why B-01 escaped.

## 6. Current workbook state and required remediation

The verification writes left the DEV synthetic workbook in a state the deployed code cannot read:

| Tab | Rows now | Baseline | Verification rows |
|---|---:|---:|---|
| `Tenants` | 51 | 50 | `T-051` (name starts `ZZ INC02 VERIFY`) |
| `Leases` | 52 | 51 | `L-052` (tenant `T-051`) |
| `AuditLog` | 202 | 197 | `AUD-00198`–`AUD-00202` |
| `Leases!C:D` | Date values | text dates | all 52 rows converted to Date by the app write |

A scoped repair was prepared (delete only `T-051`, `L-052`, `AUD-00198`–`AUD-00202`; convert only the Date-typed `start_date`/`end_date` cells back to `yyyy-MM-dd`; set those columns to plain text), but **it was not executed**: it modifies shared DEV rows and was not authorized in this session. The Apps Script project itself was restored to the accepted 12-file source and re-verified.

**Owner/authorized operator actions:**

1. **Repair the workbook.** Either authorize the prepared ID-scoped repair, or after fixing B-01 delete the three named row sets manually and normalize the Leases date cells. If B-01 is fixed to normalize Date values on read, the app will work with the existing Date cells; deleting `T-051`/`L-052`/`AUD-00198`–`AUD-00202` restores the baseline counts.
2. **Fix B-01** in `Storage.gs`/`TenantLease.gs`, add Date-object regression tests, and run `npm run check`.
3. **Fix B-02** in `Index.html`, add a selector regression test, and run `npm run check`.
4. **Redeploy:** push source, create a new version (4), and update the versioned DEV deployment. Keep `access=MYSELF` and `executeAs=USER_DEPLOYING`.
5. **Re-run live verification:** filters (50/47/3), tenant and lease create/edit/persist, audit timestamps, signed-out denial, and the second-account check.
6. **Second-account denial (not performed):** in a private window, sign in with a non-owner Google account you are authorized to use, open the versioned `/exec` URL, and confirm platform denial with no app or tenant data. Do not broaden access to make it pass.
7. Optionally correct `START_HERE!B7` (`COUNTIF(...,1)` does not count boolean TRUE) or treat the app filter as authoritative.

## 7. Remaining risks and limitations

- **B-01 and B-02 are open.** The deployed version-3 app cannot list leases against the current workbook and cannot create leases from the UI.
- The DEV workbook contains verification rows and Date-typed lease dates until repaired.
- Unauthorized-account denial remains unverified live.
- Reads are slow: the initial tenant list took ~18 s cold; leases ~7 s; each list call re-reads all canonical tabs. No pagination.
- `F-07` nested lock acquisition in `recordAudit_()` remains a low-severity residual; revisit before INC-03 financial writes.
- `PRE-01` original spreadsheet remains unavailable; no production mapping is claimed.
- `START_HERE!B7` displays 0 active tenants (workbook formula/boolean issue), not data loss.
- The empty `Lease Manager - DEV` workbook could still be mistaken for the data target.
- The deployed app has no delete/restore UI; workbook repairs are manual or via a scoped script.

## 8. Acceptance recommendation

**Do not accept INC-02, and do not start INC-03.**

The code is live, owner-only, versioned at **3**, and the three tenant filters, audit timestamp formatting, workbook headers, signed-out denial, and local regression suite all pass. However, the required CRUD test exposed a P0 read-path defect: a successful lease or tenant save converts dates to Sheet Date objects and breaks `listLeases`/`listTenants`. The lease UI is also missing its tenant options. The synthetic workbook currently reflects those writes.

Acceptance requires:

1. B-01 and B-02 fixed, with regression tests.
2. The DEV workbook repaired/restored and re-checked with `verifyTabs()`.
3. A new version deployed owner-only.
4. A clean live pass of tenant and lease creation, editing, persistence, filters, and audit timestamps.
5. Signed-out and unauthorized-second-account denial evidence.
6. This report updated with the re-verification results.
