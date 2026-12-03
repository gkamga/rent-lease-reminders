# Pre-Production Functional Enhancements — Assessment and Implementation Plan

**Document type:** Read-only assessment + implementation plan (no code changes).
**Supersedes:** conflicting product/backlog requirements in `docs/01-PRD.md` (Simplified MVP 1.2), `docs/02-ARCHITECTURE.md` and `docs/03-IMPLEMENTATION-PLAN.md` where they contradict this specification. Preserves all financial-integrity, notification-safety, consent, delivery-gate and production-readiness requirements.
**Status:** Owner-reviewed on 2026-11-28. D1–D5 are resolved (recorded in §12). D3 was **revised on 2026-11-28** to a single mandatory nonnegative Late Fee Amount, superseding the prior tri-state model. D5 was **approved on 2026-11-29** as a simple tenant-level pause with an optional resume date and reason, applying to both email and SMS. D4 (renewal fixture change) was resolved and applied during INC-11 under separate owner authorization (2026-12-01). **INC-09 (FR-01, FR-04, FR-08) is implemented, merged (PR #27, merge `187775f`) and formally ACCEPTED** (owner acceptance 2026-11-30; all seven manual-acceptance checks passed; 762 Node + 15 Python = 777 passing tests). **INC-10 (FR-02, FR-03) is implemented, merged (PR #28, merge `2dda6f4`) and formally ACCEPTED** (owner acceptance 2026-12-01; all nine manual-acceptance checks passed; 810 Node + 15 Python = 825 passing tests). **INC-11 (FR-06) is ACCEPTED** (owner acceptance 2026-12-01; all eight manual checks passed; PR #29, merge `b3419dc`; 835 Node + 15 Python = 850 tests) with the owner-authorized protected-fixture baseline applied. **INC-12 (FR-05, FR-07, plus the audit-integrity and late-fee explanation work) is ACCEPTED** (owner acceptance 2026-12-02; all eleven acceptance checks passed; PR #30 merged as `542dbd9`, final `main` `7f293c8`; 896 Node + 15 Python = 911 tests). **INC-13 (production hardening) is ACCEPTED** (owner acceptance 2026-12-03; DEV deployment v29, schema 1.3; accepted baseline `8c2e94a`; annotated tag `inc-13-accepted`; PR #32, merge `d68353d`, 2026-12-03); see `docs/INC-13-REPORT.md`. Production commissioning Stage 1 and the feature freeze are recorded in `docs/PRODUCTION-COMMISSIONING.md`; production remains NO-GO. No live delivery, provider call, trigger installation or deployment is authorized by this document.

> **Additional INC-10 clarifications (2026-11-29).** Following the owner's manual review of the corrected INC-09 dashboard, a bounded set of INC-10 clarifications was incorporated into §11 (and §12 D3): dashboard organization (balance-confirmation warning into Needs attention, balanced metric grid, metric consistency for inactive properties, Total/Tenant Rent metrics), Late Fee Amount field placement and Settings removal, Ledger audit-coverage preservation, and scope discipline. These clarifications supplement the approved INC-10 requirements. INC-10 implementation is now authorized (owner authorization 2026-11-30); protected-fixture baseline changes remain subject to separate owner authorization (§12, D4-style review).

> **Additional INC-11 clarifications (2026-12-01).** Following the owner's manual review of the INC-10 DEV dashboard, a bounded set of INC-11 clarifications was incorporated into §2 (INC-11): (1) use **three calendar months** as the single lease-expiration window across scheduling, eligibility, previews, templates, dashboard metric, Needs attention and filters, replacing both the two-calendar-month and 60-day dashboard calculations without a fixed 90-day substitute; (2) rename the three financial dashboard cards to **Expected Monthly Rent**, **Expected Tenant Rent** and **Recorded Outstanding Rent**, with explicit non-collection caveats; (3) report zero, explicit-zero, partial-coverage and stale/invalid outstanding-rent records accurately and without mandatory zero-balance entry or a new payment-tracking system; and (4) use a balanced eight-card responsive layout, correct the grammar of the Tenant Rent warning, and keep actionable warnings consolidated under Needs attention. These clarifications supplement the existing INC-11 requirements. INC-10 was formally accepted on 2026-12-01 and INC-11 implementation was **AUTHORIZED** (owner authorization 2026-12-01). The protected-fixture baseline was independently derived, separately authorized on 2026-12-01 and applied; INC-11 is now **MERGED** (PR #29, merge `b3419dc`) and awaits DEV manual acceptance. No delivery, deployment, provider call or further fixture change is authorized.

---

## 1. Repository baseline

| Item | Value |
|---|---|
| Branch | `main` |
| HEAD SHA | `d2be8f6` |
| Working tree | `main` at `d2be8f6` has no tracked modifications; one untracked file: this document (`docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md`). The earlier "clean" statement was inaccurate and is corrected here. |
| Most recent merge | `d2be8f6` Merge PR #25 (upcoming-rent uses lease rent) |
| Local regression suite | **720 Node tests + 15 Python tests = 735 passing, 0 failing** (run `2026-11-28`, `npm test`) |
| `npm run check` | Not re-run during this assessment; `npm test` subset is green. Full `check` (lint + validate:data + security:scan) must be re-run at each increment. |
| Delivery state | Email/SMS modes `DISABLED`; SMS kill switch ON; no `script.external_request` scope; no production trigger/deployment. |

Verified repo facts are cited by `file:line`. Proposed design decisions are marked **Proposed**.

> **Repository-status correction (2026-11-28).** The baseline table above originally stated the working tree was "clean (git status reports nothing to commit)". That was imprecise: the plan document itself was created as a new, untracked file, so `git status` in fact reported `?? docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md` (untracked, not ignored, inside the working tree) with no modifications to any tracked file. No tracked file was changed. This correction stands; the document is now tracked and committed with the INC-09 work.

> **Post-merge status (2026-11-30).** The INC-09 manual-acceptance correction merged as PR #27 (`187775f`). Local `main` is synchronized with `origin/main`. `npm run check` passes on `main`: 762 Node + 15 Python tests, `validate:data` PASS, and the security scan PASS (153 files, protected fixtures unchanged). **INC-09 is formally ACCEPTED** (owner acceptance 2026-11-30; all seven manual-acceptance checks passed), and **INC-10 is AUTHORIZED**.

---

## 2. Requirement-by-requirement gap analysis

Classification legend (per §6 of the specification):

1. Already implemented and available
2. Already implemented but not exposed in the UI
3. Partially implemented
4. Missing functionality
5. Existing functionality requiring correction

---

### FR-01 — Property management — **Classification: 3 (partially implemented)**

**Existing implementation**

- `Properties` schema exists: `src/services/Schema.gs:19-26` — columns `property_id`, `property_label`, `address_1`, `city`, `state`, `zip`, `time_zone`, `owner_id`, `location_is_fictional`. There is **no `unit`/`apartment` column, no `active`/`archived` flag, and no `updated_at`** on `Properties`.
- Property ID pattern `PROP-XX-##` (`Schema.gs:199`); the synthetic fixture already carries 12 properties (`test-data/csv/Properties.csv`; data dictionary `test-data/DATA-DICTIONARY.md`).
- Read-only listing exists: `listProperties_()` (`src/services/TenantLease.gs:180-192`) returning only `property_id`, `property_label`, `city`, `state`; RPC `listProperties` (`src/Code.gs:366-368`). Tenant save/select already links tenants to a property via `property_id` (`saveTenant_`, `src/services/TenantLease.gs:258-383`; tenant form property selector in `src/ui/Index.html`).
- Unit/apartment number lives on `Tenants.unit`, not on `Properties` (`Schema.gs:28-33`). Duplicate detection is tenant-scoped, not property-scoped: `findDuplicateTenantsByUnit_` (`src/services/Validation.gs:316-327`) only warns when two tenants share `property_id + unit`.

**Required behavior**

- Landlord creates/edits/deactivates/archives properties through the UI; fields: label, street address, optional unit/apartment, city, state, ZIP.
- Distinguish units at the same street address; a property without a unit is supported.
- Auto-generate stable IDs; validate; prevent accidental duplicate property/unit records.
- New properties available for tenant assignment; existing tenant/lease references survive edits; no destructive delete of properties referenced by history; property create/modify recorded in the Ledger; owner-gated.

**Gap**

- No property create/edit/deactivate/archive service function or RPC (`saveProperty_` etc. do not exist; `src/Code.gs` exposes only `listProperties`).
- No property-level `unit`/`apartment` field; no `active`/archival state; no `updated_at` for properties.
- No property duplicate detection (only tenant-level unit warnings).
- No property operations captured in `AuditLog`.

**Reusable components**

- `TAB_SCHEMAS_.Properties`, `listProperties_`, `withLock_`/`setRows_`/`getRows_` (`src/services/Storage.gs`), `buildAuditEntry_`/`recordAuditUnderLock_` (`src/services/TenantLease.gs:1185-1252`), `generateNextId_` needs a property branch, `requireOwner_` (`src/security/Auth.gs`), the property selector already present in the tenant form.

**Proposed minimal changes**

1. Extend `TAB_SCHEMAS_.Properties` with `unit` (optional), `active` (default `True`), `updated_at` (timestamp) and mark text/date columns (`Schema.gs:19-26`).
2. Add `saveProperty_` / `deactivateProperty_` (lock-protected, audited `PROPERTY_CREATED`/`PROPERTY_UPDATED`/`PROPERTY_DEACTIVATED`, ref-check against `Tenants.property_id` to block deactivation that would orphan active tenants or provide archival instead of delete), exposed via owner-gated RPCs in `src/Code.gs`.
3. Add a property/unit management view (list + add/edit modal) on the existing **Tenants & Properties** page; keep the property selector in the tenant form populated from `listProperties`.
4. Property duplicate detection (normalized address + unit) as a warning, not a hard block (landlord may legitimately have two units at one address distinguished by unit).

**Dependencies / risks** — none on other FRs; schema migration must preserve the 12 fixture rows and the `PROP-XX-##` ID convention; the `Properties.csv` fixture and its integrity hash are baseline-protected, so any fixture change requires separate review.

**Acceptance criteria** — per FR-01 (create/edit without touching the Sheet; two units at one address identifiable; unit-optional; new properties selectable on the tenant form; existing references survive edits; changes appear in the Ledger).

**Tests** — Node: property create/edit/validate/duplicate/ref-guard/audit; Python fixture unchanged unless explicitly approved.

---

### FR-02 — Simplified Late Fee Amount — **Classification: 4 (missing)**

**Existing implementation**

- Late fees are policy-based: `FeePolicies` rows linked to leases by `Leases.late_fee_policy_id` (`Schema.gs:38-48`, `Schema.gs:87-95`).
- `saveFeePolicy_` (`src/services/LateFee.gs:82-227`) accepts `FIXED > 0` or `PERCENT (0,1]`; **zero is rejected** (`normalizeFeePolicyAmount_`, `src/services/LateFee.gs:56-71`), and the lease page exposes a "Late Fee Policy" selector plus a Settings policy editor (`src/ui/Index.html` lease form `lf-fee-policy`, Settings late-fee panel ~lines 900-1080).
- The send-time fee resolution already prefers a recorded posted/waived ledger fee over policy recomputation: `lateFeeLedgerNet_` (`src/services/OutstandingRent.gs:111-138`) and `overdueFeeForLease_` (`src/services/OutstandingRent.gs:151-183`); `resolveLateFeeAmount_` (`src/services/LedgerMath.gs:322`) computes fixed/percent.

**Required behavior**

- Lease page exposes a single **Late Fee Amount ($)** field (mandatory, nonnegative integer cents); zero means "no late fee applies"; a positive value is the configured fixed fee; empty and negative are rejected; per-lease independent; no policy management required on the lease page; no percentage fees; recorded in the Ledger; included in late-payment notifications; preserve historical fees and existing financial safeguards (authorization, no auto-post); no legacy-policy fallback.

**Gap**

- No per-lease fixed amount field; zero is not representable; the lease page exposes policy complexity the landlord must not see; the Settings policy editor still exposes percentage fees.

**Reusable components**

- `overdueFeeForLease_` / `lateFeeLedgerNet_` (send-time authority), `resolveLateFeeAmount_`, `saveFeePolicy_` (for the internal policy row), `withLock_`, `buildAuditEntry_`, `parseNonNegativeCents_`/`parsePositiveCents_` (`src/services/LedgerMath.gs`).

**Proposed minimal changes**

1. Add `late_fee_cents` to `TAB_SCHEMAS_.Leases` (mandatory, non-negative integer cents; `0` = no applicable fee; default `0`). Do **not** fall back to `late_fee_policy_id` for new notifications. **Proposed (per revised D3).**
2. Extend `validateLeaseData_` (`src/services/Validation.gs:227-306`) to validate `late_fee_cents` (non-negative integer, `<= LEDGER_MAX_AMOUNT_CENTS_`).
3. Replace the lease-form "Late Fee Policy" selector with the single **Late Fee Amount ($)** input (`src/ui/Index.html` lease form); remove the landlord-facing Add Policy / Select Policy complexity and percentage configuration.
4. Extend `overdueFeeForLease_` so that `late_fee_cents` is the single authoritative per-lease amount (zero → no fee, rent-only notice; no fee re-invention); do **not** fall back to a legacy policy for new notifications.
5. Record `late_fee_cents` changes in the Ledger as a plain-language "Late fee" previous→new value (see FR-05).

**Dependencies / risks** — the field is mandatory (no empty/unset state); keep `FEE_AUTO_POST_ENABLED` false; do not affect other leases (per-lease column is inherently isolated); historical `FeePolicies` and posted `LATE_FEE` charges remain unchanged; landlord verification of per-lease amounts is a production-activation prerequisite.

**Acceptance criteria** — per FR-02 (direct entry; no policy management; per-lease independence; zero supported; no cross-lease bleed; historical records unchanged; correct fee in late-payment notices; changes visible in the Ledger).

**Tests** — Node: existing leases initialize to zero; new leases default to zero; zero and positive fixed amounts accepted; negative and empty rejected; no legacy-policy fallback; per-lease independence; zero introduces no fee and sends rent-only; correct applicable fee in late-payment notices; historical fees intact and not double-counted; financial authorization safeguards effective; late-fee changes appear in the Ledger; no automatic charges posted.

---

### FR-03 — Tenant Rent and Total Rent — **Classification: 4 (missing)**

**Existing implementation**

- Monthly rent is a single field `Leases.rent_cents` (`Schema.gs:38-48`), required and positive (`validateLeaseData_`, `src/services/Validation.gs:227-306`). No `tenant_rent`/`total_rent` fields exist anywhere (verified).
- The upcoming-rent reminder uses the full lease rent: `buildUpcomingRentWorkflow_` reads `parsePositiveCents_(lease.rent_cents)` (`src/notifications/Eligibility.gs:614-631`).
- The overdue reminder amount is **the landlord-entered outstanding-rent snapshot**, not a computed `Total Rent − payments`: `buildOverdueRentWorkflow_` (`src/notifications/Eligibility.gs:674-821`) uses `outstandingSnapshotAssessment_` and `overdueFeeForLease_`.
- The legacy ledger can compute reconciled payments per period (`computePeriodBalances_`, `src/services/Schema.gs:502-578`; `RentLedger.gs`), but it is **not** wired into the simplified overdue workflow.

**Required behavior**

- Two enterable amounts: **Tenant Rent** (the tenant's monthly portion) and **Total Rent** (full contractual rent). Validation: total > 0; tenant ≥ 0; tenant ≤ total. No "Government Rent" field/page.
- Upcoming reminder amount = **Tenant Rent**; no payment demand when Tenant Rent is 0.
- Late-payment amount = **max(0, Total Rent − Total Payments Received) + applicable outstanding late fee**, while **preserving** the existing landlord-entered "verified outstanding rent" workflow (Verified Outstanding Rent + fee). Subsidized-tenant safeguards (do not present a government shortfall as the tenant's personal debt; do not auto-authorize fees on government-only balances; require verification).
- Single authoritative source; no independently editable duplicate rent across tenant and lease; historical obligations preserved; renewals/amendments keep or update amounts; import/export updated; safe migration; records requiring landlord verification identified; rent changes recorded in the Ledger.

**Gap**

- Only one rent field. No Tenant Rent/Total Rent split. Upcoming uses full rent. No zero-tenant-rent suppression. Overdue is snapshot-only (no `Total Rent − payments` path). No subsidized-tenant wording/guard.

**Reusable components**

- `Leases.rent_cents` (retain as **Total Rent**), `buildUpcomingRentWorkflow_`, `buildOverdueRentWorkflow_`, `overdueFeeForLease_`, `computePeriodBalances_`/`computeReconciliationBlockers_` (for a "total reconciled payments received" figure if the owner opts into that path), `Import.gs`, `Backup.gs`.

**Proposed minimal changes (recommended design)**

1. **Data model:** retain `Leases.rent_cents` as **Total Rent**; add `Leases.tenant_rent_cents` (non-negative integer cents) for **Tenant Rent**. Validate `tenant_rent_cents ≤ rent_cents` and `rent_cents > 0`. (This matches the specification's own guidance "retain rent_cents as Total Rent and introduce tenant_rent_cents", and keeps a single authoritative lease record rather than duplicating rent on the tenant.)
   - **Note:** the specification says the "Rent column" is on the Tenants page; in this codebase monthly rent lives on the **Lease** record (the "Tenants & Properties" page has a Leases sub-view). The two enterable amounts therefore surface on the lease form/table, and the tenant view may show the active lease's Tenant/Total rent as derived values. This is a factual correction to the specification, not a conflict with its intent.
2. **Upcoming reminder:** `buildUpcomingRentWorkflow_` reads `tenant_rent_cents`; `tenant_rent_cents <= 0` → new suppression reason (`NO_TENANT_RENT` / "no payment demand for a fully-subsidized tenant") instead of `INVALID_LEASE_RENT`.
3. **Late-payment amount:** preserve the landlord-entered snapshot path unchanged (Verified Outstanding Rent + applicable fee). **Owner decision required** on whether to also add an automated `Total Rent − reconciled payments` path (see §12, Decision D1). Regardless, the decision rows/templates must carry both `tenant_rent` and `total_rent` and the message wording must distinguish the property-level outstanding balance from the tenant's verified personal obligation for subsidized tenants.
4. **Migration:** import/export (`src/services/Import.gs`, `Backup.gs`) updated for `tenant_rent_cents`; on migration, do **not** assume existing `rent_cents` implies a verified Tenant Rent — flag leases where the tenant portion is unknown for landlord verification. Rent changes recorded in the Ledger (FR-05).

**Dependencies / risks** — This is the highest-risk change: it touches schema, validation, notification amounts, templates, dashboard totals, import/export, migration and the fixture/oracle. The overdue "Total Rent − payments" question is an unresolved business rule (§12 D1). The upcoming-rent change alters the `UPCOMING_RENT` expected-notification oracle.

**Acceptance criteria** — per FR-03 (two columns; enterable; no government field; validation; upcoming = Tenant Rent; zero Tenant Rent → no demand; late-payment formula; snapshot workflow preserved; no double late fee; history unchanged; rent changes in Ledger).

**Tests** — Node financial: conventional/partial/full/zero-subsidized; invalid combinations; partial/full/no/over payment; zero-fee; authorized fixed fee; previously-paid fee; government-only balance; unknown/stale balance; historical preservation; renewal/amendment. Notification: upcoming uses Tenant Rent; zero-tenant-rent suppression; email/SMS consistency; preview=dispatch consistency; fixture/oracle updates.

---

### FR-04 — Independent Last Updated dates — **Classification: 3 (partially implemented)**

**Existing implementation**

- Independent `updated_at` timestamp columns exist on both `Tenants` and `Leases` (`Schema.gs:28-37`, `Schema.gs:38-48`), written by `buildRowFromColumns_`/`buildLeaseRowFromColumns_` (`src/services/TenantLease.gs:1144-1179`).
- `listTenants_` and `listLeases_` return a normalized `updated_at` (`src/services/TenantLease.gs:115`, `src/services/TenantLease.gs:826`).
- Timezone display helper exists: `formatAuditTimestamp_` / `getConfiguredTimeZone_` (`src/services/DateTime.gs:278-285`, `src/services/DateTime.gs:243-270`).

**Gap**

- `saveTenant_`/`saveLease_` **always** set `updated_at = new Date().toISOString()` on every save, with no change detection — an unchanged save bumps the timestamp (violates "unchanged records retain their previous timestamps").
- Neither the Tenants table nor the Leases table displays a **Last Updated** column (Tenant columns: Name, Property/Unit, Contact, Leases, Status, SMS — `src/ui/Index.html:558-567`; Lease columns: ID, Tenant, Start, End, Rent, Due, Status, Renewal — `src/ui/Index.html:602-611`). No sorting by Last Updated.

**Required behavior**

- Display **Last Updated** on both pages; system-generated, not editable; bump only on a real persisted business change; independent per record; notification sends/views do not touch timestamps; local-timezone display; sorting; consistent rules for import/bulk/renewal/amendment.

**Gap summary** — columns exist but (a) no change detection and (b) not displayed/sortable.

**Reusable components** — `updated_at` columns, `normalizeTimestampValue_`, `formatAuditTimestamp_`, `compareDateOnly_`-style sort, the existing `before`/`after` snapshots already captured in `saveTenant_`/`saveLease_`.

**Proposed minimal changes**

1. Add a change-detection step to `saveTenant_`/`saveLease_`: compare the normalized incoming business fields against the existing row; if unchanged (and not a create), preserve the stored `updated_at` and skip the write/audit (return `unchanged: true`). **Proposed.**
2. Add a **Last Updated** column to the Tenants and Leases tables rendered with `formatAuditTimestamp_` (client renders the pre-formatted value returned by the RPC); add a sort toggle.
3. Confirm existing consent/opt-out and fee-link mutations keep bumping the *correct* record's `updated_at` (they already do — `authorizeTenantSms_`/`reconcileSmsStop_` bump tenant; `saveFeePolicy_` bumps linked leases for the `late_fee_policy_id` change).

**Dependencies / risks** — change detection must compare *canonicalized* values (date/timestamp normalization) to avoid false "changed" results; must not skip a write when consent/opt-out/occupancy genuinely changed; import/bulk/renewal must apply the same rule.

**Acceptance criteria** — per FR-04 (both pages display Last Updated; independent; unchanged saves preserve timestamps; actual changes appear in Ledger; accurate local-timezone formatting).

**Tests** — Node: unchanged tenant/lease save preserves timestamp; changed field bumps the correct record only; notification send/view does not bump; import/renewal/amendment rules.

---

### FR-05 — Mandatory Operations Ledger — **Classification: 3 (partially implemented)**

**Existing implementation**

- `AuditLog` schema exists (`Schema.gs:153-165`: `audit_id`, `at`, `actor`, `action`, `entity_type`, `entity_id`, `reason`, `before_redacted`, `after_redacted`), append-only, lock-protected, unique-ID, redacted: `buildAuditEntry_`/`appendAuditEntriesUnderLock_`/`recordAuditUnderLock_` (`src/services/TenantLease.gs:1185-1252`).
- Actions already captured: `TENANT_CREATED/UPDATED/DEACTIVATED`, `TENANT_SMS_AUTHORIZED(_BULK)`, `TENANT_SMS_AUTHORIZATION_DISABLED`, `TENANT_SMS_OPT_OUT_OWNER_RECONCILED`, `LEASE_CREATED/UPDATED`, `OUTSTANDING_RENT_SAVED`, `FEE_POLICY_CREATED/UPDATED`, `LATE_FEE_CANDIDATES_GENERATED/APPROVED/WAIVED/ADJUSTED`, plus notification/run audit rows (Dispatcher, EmailDispatcher, SmsDispatcher).
- `getAuditLog(filters)` RPC exists (`src/Code.gs:292-322`) but filters only by `action`/`entityType`/`limit`; returns raw action codes and JSON `before/after`, not plain-language descriptions.
- Actor attribution: `currentActor_()` returns the active user's email, else `'webapp'` (`src/security/Auth.gs:24-32`).

**Gap**

- No dedicated **Ledger** tab (nav has Dashboard, Tenants & Properties, Outstanding Rent, Reminders + Settings — `src/ui/Index.html:469-476`). `getAuditLog` is rendered only inside the Settings "activity" panel.
- Missing operations: property create/edit/deactivate (FR-01), unit changes, reminder pause/resume (feature itself missing — §5.1), consent/permission changes are captured but not surfaced as readable rows.
- No plain-language descriptions ("Lease · Updated · Late fee: $100 → $150"); no previous/new value rendering beyond raw JSON; no date-range/category/tenant/property search, sort, or CSV export.

**Gap summary** — a solid audit mechanism exists; the gap is coverage for the new operations, human-readable rendering, and a dedicated read-only Ledger UI with search/filter/sort/export.

**Reusable components** — `AuditLog` + `buildAuditEntry_`/`recordAuditUnderLock_`, `getAuditLog`, `formatAuditTimestamp_`, `exportAllTabRows_`, `jsonSafeRow_` (`src/services/Storage.gs:383-403`), existing reason/`before_redacted`/`after_redacted` evidence.

**Proposed minimal changes**

1. Do **not** create a second audit store. Extend the existing `AuditLog`: (a) add audit rows for every new FR-01/FR-02/FR-03 mutation (property, late-fee, tenant/total rent) and pause/resume; (b) ensure each relevant action carries a concise plain-language `reason` and machine-readable `before_redacted`/`after_redacted` (the current JSON snapshots are sufficient raw evidence; the *display* layer renders them readably).
2. Add `listLedgerEntries_(filters)` RPC (owner-gated) with filters: date range, category (`entity_type`), tenant, property, search on `entity_id`/description; newest-first; paginated.
3. Add a **Ledger** tab (read-only) with the FR-05 columns (Date, Category, Operation, Details), search/filter/sort, and CSV export guarded against formula injection (prefix `=`, `+`, `-`, `@`, tab/CR with a leading `'` on export — see §9.4).
4. Keep the Notifications tab (FR-07) strictly separate from the Ledger.

**Dependencies / risks** — the audit-capture requirement must be folded into **every** earlier increment that creates/mutates records (FR-01 property, FR-02 late fee, FR-03 rent); do not defer capture to the Ledger-UI increment. Never expose secrets or raw contact values (existing redaction via `redactTenantAuditSnapshot_`/`maskTenantAuditContact_` and `before_redacted`/`after_redacted` already applies). Failed operations are not audited as success (audit rows are written only after a successful mutation under the lock).

**Acceptance criteria** — per FR-05 (dedicated tab; properties/tenants/leases/outstanding-rent/pause-resume operations; rent and late-fee changes traceable; renewals traceable; previous/new values; correct actor/time; no fabricated success; search/filter/sort/export; no duplicate audit mechanism).

**Tests** — Node: coverage per operation; previous/new values; actor attribution (`webapp` vs email); unchanged op not audited; failed op not audited; retry/concurrency (unique audit IDs under lock); redaction; export sanitization; filter/sort.

---

### FR-06 — Lease expiration notification three months prior — **Classification: 5 (existing functionality requiring correction)**

**Existing implementation**

- Lead time is a single constant: `RENEWAL_LEAD_MONTHS_ = 2` (`src/notifications/Calendar.gs:13`); `renewalReminderDate_` applies `-RENEWAL_LEAD_MONTHS_` via `addMonthsToDateOnly_` (`src/notifications/Calendar.gs:74-77`, `:40-63`) which already clamps month-end and handles February/leap years correctly.
- Due-type determination and scheduling both use it: `determineDueNoticeTypes_` (`src/notifications/Calendar.gs:90-117`), `nextScheduled*` helpers.
- Dashboard uses a **two**-month window: `countExpiringLeasesWithinMonths_(..., 2)` (`src/services/Dashboard.gs:342-360`, `:460`) and a 60/90-day window (`buildDashboardExpiringLeases_`, `src/services/Dashboard.gs:11-12`, `:286-334`).
- UI/templates/docs say "2 calendar months before expiration" (`src/ui/Index.html:709`, `:1576`; PRD/README).

**Required behavior**

- Change lead time to **three calendar months**; calendar-month arithmetic (already correct); month-end/February/leap-year correct; preserve timezone, supersession rules, duplicate protection; update planning, eligibility, preview, templates, dashboard, docs and tests; provide owner-reviewable transition/recovery for leases whose 3-month date has already passed; no retroactive/duplicate send.

**Gap**

- A single constant plus dashboard window constants plus copy/tests; but the renewal decisions are pinned by the synthetic oracle (`test-data/csv/ExpectedNotifications.csv`, `ExpectedRuns.csv`) which encodes two-month decisions — changing the constant will shift many renewal reminder dates and break the **300/300 channel-decision and 3/3 aggregate-run regression oracles**.

**Reusable components** — `addMonthsToDateOnly_` (already correct for the month-end cases), `determineDueNoticeTypes_`, `renewalReminderDate_`, supersession/duplicate guards in `buildLeaseRenewalWorkflow_` (`src/notifications/Eligibility.gs:827-905`).

**Proposed minimal changes**

1. Set `RENEWAL_LEAD_MONTHS_ = 3`.
2. Change the dashboard lease-expiry metric **and** the leases-expiring attention items to the same **three-calendar-month** calculation (replace the 60/90-day and two-month windows with a 3-month window and update copy to "within three calendar months"). The overview metric and the attention queue must agree.
3. Update UI copy and templates/docs (`src/ui/Index.html:709`, `:1576`, PRD, README, readiness checklist).
4. **Regenerate/repin the notification oracle** (`ExpectedNotifications.csv`, `ExpectedRuns.csv`, `fixture-integrity.json`) for the three-month schedule — this is a **baseline fixture change that requires separate owner review** per `test-data/README.md` and `CLAUDE.md` (never refresh hashes to conceal a failure).
5. **Transition mechanism:** identify leases whose new 3-month reminder date falls on/before the migration date but after the old 2-month date; surface them for owner review; never auto-send retroactively; never resend a `LEASE_RENEWAL` already recorded (the existing `classifyEventKeySendLog_`/`priorRenewalDelivery_` idempotency already prevents duplicates by event key, which encodes the lease end date).

**Dependencies / risks** — the oracle regeneration is the main risk and a review gate. The `LEASE_RENEWAL` event key embeds the end date, so existing idempotency survives the change; the corrected-end-date review path already exists (`priorRenewalDelivery_`).

**Acceptance criteria** — per FR-06 (three-month scheduling; month-end/leap correctness; no duplicate of prior sends; dashboard reflects three months; docs/tests updated).

**Tests** — Node: `renewalReminderDate_` for `2027-03-31→2026-12-31`, `2027-06-30→2027-03-30`, `2027-05-31→2027-02-28`, `2027-12-15→2027-09-15`; leap-year February; transition/recovery; duplicate prevention; dashboard three-month count. Fixture/oracle regeneration reviewed separately.

---

### FR-07 — Post-notification reporting — **Classification: 3 (partially implemented)**

**Existing implementation**

- `SendLog` already stores the amount communicated at send time (`amount_snapshot_cents`), channel, notice type, tenant, lease, `rent_period`, masked recipient, status, provider id, error code, timestamps (`Schema.gs:126-141`). `RunLog` stores per-run counts (`Schema.gs:142-152`). SMS provider status sync exists (`SmsStatus.gs`).
- `getRecentReminders(limit)` RPC exists (`src/notifications/Dispatcher.gs:396`, `:507-553`) returning a small newest-first list of events + runs (capped 12/5), rendered inside the **Settings** modal as "recent reminders" (`src/ui/Index.html` `loadRecentReminders`).
- Email status is `ACCEPTED_BY_GOOGLE` (not "delivered") — already correct per the spec's status-accuracy rule.

**Gap**

- No dedicated **Notifications** tab. The "Reminders" page is the *preview/dry-run* page, not a reporting page.
- No full report fields (property/unit, type, period/expiration, channel, amount, status, failure/suppression reason); no summary counts (sent per type, failed, skipped/suppressed, unresolved; unique-tenants vs messages distinction); no filtering by date/type/tenant/property/channel/status; no sorting; no CSV export.

**Reusable components** — `SendLog`/`RunLog` schemas, `getRecentReminders_`, `getSmsDeliveryStatus_`/`pollSmsDeliveryStatus_`, `classifySendLogStatus_` (`src/notifications/Idempotency.gs:25`), `maskNotificationRecipient_`, `jsonSafeRow_`.

**Proposed minimal changes**

1. Add `getNotificationReport_(filters)` RPC: join `SendLog` to `Tenants`/`Leases`/`Properties` to enrich with tenant name, property, unit; return type, period/lease-end, channel, `amount_snapshot_cents`, status, failure/suppression reason; filters (date range, type, tenant, property, channel, status); sort; summary counts (sent/failed/skipped/suppressed/unresolved; unique tenants vs total messages); clearly distinguish LIVE vs TEST/dry-run via the existing `run_id`/`status` mode markers (as in `latestRunOutcome_`, `src/services/Dashboard.gs:527-568`).
2. Add a dedicated **Notifications** tab (distinct from the Reminders preview page and from the Ledger).
3. Add CSV export (with formula-injection guarding) for the report.
4. Preserve the amount snapshot at notification time (already stored); never reconstruct from later-edited financial records.

**Dependencies / risks** — depends on the Ledger/notification lifecycle staying separate; the synthetic `SendLog` fixture only has 6 historical rows, so reporting of rich history is limited until real runs exist; ensure no test/dry-run rows are counted in production totals.

**Acceptance criteria** — per FR-07 (dedicated tab; three categories reportable independently; amounts match recorded notifications; summary counts accurate; filters/export work; email/SMS status accurately represented; production distinguishable from test/preview).

**Tests** — Node: report enrichment, filters, sort, summary counts, unique-tenant vs message distinction, LIVE/TEST/DRY distinction, CSV injection guard, amount-snapshot preservation.

---

### FR-08 — Dashboard simplification — **Classification: 5 (existing functionality requiring correction)**

**Existing implementation**

- Four primary tiles render correctly (`renderDashboardSummaries`, `src/ui/Index.html:1552-1589`; `buildPrimaryMetrics_`, `src/services/Dashboard.gs:440-462`).
- The technical/diagnostic messages the spec names are currently produced: "No outstanding balances have been recorded for `period` yet." (`buildOutstandingRentStatus_`, `src/services/Dashboard.gs:498-500`, surfaced in `src/ui/Index.html:1579-1586`) and "`N` scheduled reminder date(s) without a recorded preview." (`NOTIFICATION_MISSED`/`NOTIFICATION_PREVIEW_DUE` exceptions, `src/services/Dashboard.gs:739-878`, rendered via `groupDashboardAttention` `src/ui/Index.html:1507-1550`).

**Gap**

- The dashboard is missing the recommended business metrics (number of properties, active tenants, total monthly rent, monthly Tenant Rent, leases expiring within three months, upcoming reminder dates, reminder sent counts); it still surfaces preview/dry-run/missed-run diagnostics to the landlord; totals do not yet distinguish Tenant vs Total Rent (FR-03).

**Reusable components** — `getDashboard_` already computes `primaryMetrics`, `kpis` (active tenant count, etc.), `reminders` (next scheduled dates), and read-only exceptions; `buildPrimaryMetrics_`, `countVacantUnits_`.

**Proposed minimal changes**

1. Remove/relocate the `NOTIFICATION_MISSED`, `NOTIFICATION_PREVIEW_DUE` and the "no balances recorded" *diagnostic* copy from the primary dashboard (relocate technical details to Settings/administrative diagnostics).
2. Add landlord-friendly metrics: properties count, active tenants, **total monthly rent** and **monthly Tenant Rent** (once FR-03 lands), current outstanding rent, applicable outstanding late fees (only where reliably available), leases expiring within three months (FR-06), upcoming reminder dates, and reminder-sent counts (from FR-07).
3. Keep critical plain-language action items ("Email reminders are disabled", "N notifications could not be sent", "Update outstanding rent before late-payment reminders", "N leases are expiring soon").

**Dependencies / risks** — depends on FR-03 (Tenant/Total Rent totals), FR-06 (three-month window), FR-07 (sent counts). Keep diagnostics preserved in Settings.

**Acceptance criteria** — per FR-08 (nontechnical; the named diagnostic messages removed; similar messages relocated; business info retained; critical conditions in plain language; totals reconcile; Tenant vs Total Rent distinction respected).

**Tests** — Node/UI: tiles render landlord-friendly values; the named messages absent from dashboard; critical-action items still shown; totals reconcile.

---

## 3. Cross-functional notification rules

The three authoritative rules and their implementation targets:

| Notification | Business rule | Current | Change |
|---|---|---|---|
| Upcoming rent | Use **Tenant Rent** | Uses full `lease.rent_cents` (`Eligibility.gs:618`) | Read `tenant_rent_cents`; suppress zero (FR-03) |
| Late-payment | `max(0, Total Rent − Total Payments Received) + applicable outstanding fee` | Uses landlord snapshot + fee (`Eligibility.gs:674-821`) | Preserve snapshot path; add/confirm Total-Rent path per owner decision D1; subsidized wording/guards (FR-03) |
| Lease expiration | **3** calendar months before expiration | 2 months (`Calendar.gs:13`) | Constant + dashboard + oracle + transition (FR-06) |

The full lifecycle (eligibility → scheduling → amount → preview → message → dispatch-time revalidation → delivery → provider status reconciliation → reporting → recovery → idempotency) must apply the same rules to email and SMS. The existing single decision engine (`buildNotificationPreview_` → planners → dispatchers) is the shared source of truth; **do not** create separate email/SMS calculation paths. Verified consistency points: `buildUpcomingRentWorkflow_`/`buildOverdueRentWorkflow_`/`buildLeaseRenewalWorkflow_` feed both `EmailPlanner.gs` and `SmsPlanner.gs`; the `SendLog` event key + `classifyEventKeySendLog_` provide idempotency; dispatch-time revalidation exists in `EmailDispatcher.gs`/`SmsDispatcher.gs` (`validateEmailEventBeforeSend_`/`validateSmsEventBeforeSend_`).

---

## 4. Production-readiness blockers (current status)

| Blocker | Status | Notes / source |
|---|---|---|
| 5.1 Tenant reminder pauses | **Missing** | No `paused` field or pause/resume RPC (verified); README names `T-007`/`T-016` pause preferences as an unsupported, delivery-blocking limitation. Must be added in the production-hardening increment and captured in the Ledger (FR-05). |
| 5.2 Production scheduler | **Partially implemented** | Owner-gated, private installer exists (`TriggerInstaller.gs`); no production trigger installed; `dailyDispatcher_`/`dispatchScheduledChannels_` private. |
| 5.3 Missed-run recovery | **Partially implemented** | Missed dates are detected/reported (`getNotificationScheduleStatus_`, dashboard), but no owner-approved resend/recovery procedure is wired. |
| 5.4 Environment isolation | **Implemented at design level** | DEV/PROD projects + workbooks documented; no production resources exist; owner-only auth. |
| 5.5 Email readiness | **Partially implemented** | Mode/kill-switch/quota/template gates implemented; LIVE account/quota/template approvals (PRE-06/09) open. |
| 5.6 SMS readiness | **Partially implemented** | Adapter/planner/dispatcher/status/opt-out/STOP reconciliation implemented; transport scope absent; Twilio external approvals (PRE-07) open. |
| 5.7 Real-data readiness | **Partially implemented** | Import/schema/validation exist; PRE-01 onboarding mapping is defined in `ONBOARDING-DATA-MAPPING.md`, but the completed landlord template is missing. |
| 5.8 Rollback/recovery | **Implemented** | Kill switches, backup/restore, append-only financial history + audit. |

These blockers remain in the backlog and are carried into Increment E (production hardening); they are not addressed by FR-01–FR-08 alone.

---

## 5. Data-model changes and migration strategy

**Proposed schema changes** (all additive to preserve history; existing rows are never rewritten destructively):

| Table | Change | Purpose |
|---|---|---|
| `Properties` | Add `unit` (optional), `active`, `updated_at` | FR-01 |
| `Leases` | Add `tenant_rent_cents`; add `late_fee_cents` | FR-03, FR-02 |
| `Tenants`/`Leases` | Existing `updated_at` retained (no new column) | FR-04 |

No deletion of existing columns or financial history. `SCHEMA_VERSION_` (`Schema.gs:6`) is bumped; `verifyTabHeaders_`/`setRows_` already fail closed on header drift, so a schema bump requires the header to be added to the workbook before writes (migration step).

**Migration strategy:**

1. Back up the workbook (`createBackup`, `Backup.gs`).
2. Add new columns to `Properties`/`Leases` via a versioned migration step; existing rows get safe defaults (`Properties.unit=''`, `active='True'`, `updated_at=''`; `Leases.tenant_rent_cents` default empty → "unknown"; `Leases.late_fee_cents` default `0` = no late fee applies).
3. **Do not** assume existing `rent_cents` implies a verified Tenant Rent for subsidized tenants. Landlord verifies `tenant_rent_cents` per lease before notifications use it; unverified rows are surfaced (FR-03).
4. Import/export (`Import.gs`, `Backup.gs`) updated for the new columns; `test-data` fixtures and `fixture-integrity.json` updated only with separate review.

**Backward compatibility:** the new `late_fee_cents` is the single authoritative per-lease amount; legacy policy amounts are not auto-migrated into it, and no legacy-policy fallback is used for new notifications. Historical `FeePolicies` rows and posted `LATE_FEE` charges are preserved unchanged.

---

## 6. Financial-calculation impact assessment

- **Integer cents:** all new amounts use existing `parsePositiveCents_`/`parseNonNegativeCents_`/`LEDGER_MAX_AMOUNT_CENTS_` (`LedgerMath.gs`). No floating-point dollars.
- **Upcoming rent:** switches from `rent_cents` (total) to `tenant_rent_cents` (tenant portion). No charge is generated, posted, or reconciled (unchanged).
- **Late-payment:** two supported forms: (a) landlord-entered **Verified Outstanding Rent** + applicable outstanding fee (existing, preserved); (b) optionally computed `max(0, Total Rent − total reconciled payments received)` + fee (owner decision D1). The "applicable outstanding fee" already prefers a posted/waived ledger fee over recomputation and never double-counts (`lateFeeLedgerNet_`).
- **Subsidized safeguards:** no auto-fee on government-only balances; no misrepresentation of a government shortfall as personal tenant debt; wording distinguishes property-level balance from verified personal obligation.
- **No payment invention:** the app never fabricates payments; the computed path is used only when verified reconciled payments already exist.
- **Ledger impact:** rent and late-fee changes are audited (FR-05); readiness invalidation semantics for the legacy ledger are unchanged.

---

## 7. Notification-lifecycle impact assessment

- Amount source for upcoming changes (FR-03); overdue amount semantics clarified (FR-03); renewal lead time changes (FR-06).
- **Idempotency:** event keys remain `NOTICE_TYPE|id|period-or-date|CHANNEL`; the lease-renewal key embeds the end date, so the three-month change does not weaken duplicate prevention. Upcoming/overdue keys embed the period, so a Tenant-Rent change does not change the key (amount is a snapshot at send time).
- **Dispatch-time revalidation:** the existing guards re-check eligibility/amount immediately before send; the new amounts flow through the same decision→planner→dispatcher path.
- **Amount snapshot:** `SendLog.amount_snapshot_cents` already preserves the amount at notification time for FR-07 reporting.
- **Templates:** placeholder set (`Templates.gs:9-14`) is extended only if wording requires new fields; otherwise `monthly_rent`/`total_due` are repointed to Tenant Rent / total-due semantics. No arbitrary placeholders.

---

## 8. Operations Ledger design and audit-coverage matrix

**Design:** extend the existing `AuditLog` (no new store). Each entry keeps `at`, `actor`, `action`, `entity_type`, `entity_id`, `reason`, `before_redacted`, `after_redacted`. The Ledger tab renders these into plain language via a display map keyed by `action`.

**Audit-coverage matrix:**

| Operation | `action` | Exists? |
|---|---|---|
| Property created / modified / deactivated | `PROPERTY_CREATED/UPDATED/DEACTIVATED` | **Add (FR-01)** |
| Tenant created / modified / deactivated | `TENANT_CREATED/UPDATED/DEACTIVATED` | Yes |
| Contact / consent / opt-out changes | `TENANT_SMS_AUTHORIZED(_BULK)`, `..._DISABLED`, `..._OPT_OUT_OWNER_RECONCILED` | Yes |
| Reminder pause / resume | `TENANT_REMINDERS_PAUSED/RESUMED` | **Add (§5.1)** |
| Lease created / modified / renewed / terminated | `LEASE_CREATED/UPDATED` | Yes (renewal/status via `LEASE_UPDATED`) |
| Tenant Rent / Total Rent changes | `LEASE_UPDATED` (with readable prev/new) | Yes (display enhancement) |
| Late Fee Amount changes | `LEASE_UPDATED` (with readable prev/new) | Yes (display enhancement) |
| Outstanding rent saved/corrected/settled | `OUTSTANDING_RENT_SAVED` | Yes |
| Fee policy/approval/waiver/adjustment | `FEE_POLICY_*`, `LATE_FEE_*` | Yes |

**Integrity:** audit rows are appended under the same script lock as the mutation; unchanged/failed operations are not audited; `audit_id` uniqueness prevents duplicate rows; redaction (`before_redacted`/`after_redacted`, masked contacts) prevents PII/secret exposure.

---

## 9. Security and privacy impact assessment

1. **Authorization:** all new RPCs call `requireOwner_()` (or a private service that does). No `doPost`, no anonymous access, no new scopes.
2. **Scope:** no `script.external_request` (URL Fetch) or Gmail scope is added by any FR. Email stays `script.send_mail`; SMS transport remains without the external-request scope (still disabled).
3. **Privacy:** property address is a new business field; audit entries must not store raw tenant contact values (reuse `redactTenantAuditSnapshot_`/`maskTenantAuditContact_`). Ledger/notification exports mask recipients.
4. **CSV export / formula injection:** exported cells are sanitized (prepend `'` to values beginning with `=`, `+`, `-`, `@`, tab, CR) to prevent spreadsheet formula injection when the owner opens a CSV.
5. **No weakening:** financial history append-only, no destructive delete, delivery kill switches and mode matrices unchanged.

---

## 10. Dependency analysis

- **FR-03 is the linchpin** for FR-08 dashboard totals and part of FR-02/FR-07 wording.
- **FR-06** changes the renewal oracle (baseline fixture review gate).
- **FR-05 audit capture** must accompany FR-01/FR-02/FR-03 (and §5.1) — do not defer capture to the Ledger-UI increment.
- **FR-07 reporting** is independent but benefits from FR-03 (rent distinctions) and the existing amount snapshots.
- **FR-01, FR-04, FR-08** are largely independent and can land first (core usability).

---

## 11. Incremental implementation backlog

Renumbered into the existing backlog as **INC-09 through INC-13**, superseding the earlier INC-09/INC-10 definitions in `docs/03-IMPLEMENTATION-PLAN.md` where they conflict. Each increment is independently reviewable, individually mergeable, and includes its own tests, security/financial review, and rollback.

### INC-09 — Core usability (FR-01, FR-04, FR-08)
- Property management (create/edit/deactivate, unit, duplicate guard, Ledger capture).
- Independent Last Updated: change detection + display + sort.
- Dashboard simplification (remove diagnostics; add properties/active-tenants/rent metrics where not blocked by FR-03; keep critical action items).
- **Rollback:** schema columns additive; UI-only changes revert cleanly.
- **Review:** `financial-integrity-reviewer` not required (no ledger arithmetic); standard owner review.

### INC-10 — Financial and notification calculations (FR-02, FR-03)

> **Implementation status (2026-12-01):** **merged to `main`** with a normal merge commit (`2dda6f4`, PR #28); evidence and the owner acceptance checklist are in `docs/INC-10-REPORT.md`. The final-acceptance corrections (portfolio rent metrics, tenant rent entry, partially subsidized safeguard) are included. **DEV manual acceptance is pending; not deployed to DEV or PROD; no live delivery.**

Preserved owner-approved requirements (do not narrow or replace these during implementation):

- **Tenant Rent and Total Rent** replace the existing Rent column on the Tenants page. Both amounts remain enterable through the existing tenant management workflow (tenant add/edit; no forced navigation to another page). No Government Rent column and no separate rent-management page.
- **One fixed Late Fee Amount per lease.** Existing and new leases default to zero. No tri-state model and no legacy-policy fallback for new reminders.
- **Upcoming payment reminders use Tenant Rent.**
- **Late-payment notifications use `max(0, Total Rent − Total Payments Received) + applicable outstanding Late Fee`.** Preserve the landlord-entered outstanding rent as the primary operational source (Verified Outstanding Rent + applicable fee), and require reconciliation rather than silently choosing an amount when the two conflict.
- **Prevent duplicate fees and misleading tenant payment demands** (zero Tenant Rent suppresses a payment demand; no double-counting of assessed fees; no government shortfall presented as personal tenant debt).
- **Capture relevant business changes in `AuditLog`** (rent and late-fee changes with previous/new values).

Implementation scope:

- Per-lease Late Fee Amount (single mandatory nonnegative amount; `0` = no fee; no legacy-policy fallback).
- Tenant Rent / Total Rent (schema, validation, migration, import/export, dashboard totals).
- Upcoming = Tenant Rent; zero-tenant-rent suppression; subsidized wording/guards; late-payment semantics per owner decision D1; Ledger capture.
- **Rollback:** additive columns; financial history untouched; notification amount reverts to prior source.
- **Review:** **`financial-integrity-reviewer` required** (ledger-adjacent amount sources, fee eligibility, notification amounts).

**Additional owner clarifications (incorporated 2026-11-29).** These supplement the requirements above; they do not narrow or replace them.

*Dashboard organization (fold into INC-10 — do not reopen INC-09):*

- Move the outstanding-rent balance confirmation warning into the existing **Needs attention** section; do not maintain a separate warning section for the same actionable information. Use concise, nontechnical wording.
- Preserve the existing balance-freshness safeguards and the **Update balances** action, and clearly indicate when displayed outstanding rent is not confirmed as current.
- The actual balance-confirmation rule is already implemented and must be preserved — no arbitrary new freshness rule may be introduced without approval: `outstandingSnapshotAssessment_` (`src/services/OutstandingRent.gs:85-103`) marks a positive snapshot `STALE` when its `as_of_date` falls before the period start (`YYYY-MM-01`) or after the run date, and `INVALID` when the amount is unparseable; `buildOutstandingRentStatus_` (`src/services/Dashboard.gs:495-544`) sets `needs_update` when any snapshot is stale or invalid and emits the "not confirmed as current" message. A missing row is `MISSING` (never a balance, never a warning). There is no time-age rule.
- Arrange the dashboard metric cards in a balanced responsive grid.
- Add **Total Rent** and **Tenant Rent** dashboard metrics once FR-03 lands (part of the INC-10 financial requirements).
- **Metric-consistency finding (verified — resolve in INC-10):** `total_properties` is `properties.length` (`src/services/Dashboard.gs:480`) and therefore includes deactivated properties, while `countVacantUnits_` (`src/services/Dashboard.gs:391-442`) counts every tenant-less property record — including deactivated ones — as a vacant unit and does not filter the "Vacant" tenant branch by property `active`. `active_tenants` is consistent (counts tenants whose `active` flag is true; `deactivateProperty_` blocks deactivation while an active tenant still references the property, `src/services/TenantLease.gs:458-466`). INC-10 must adopt one consistent treatment of inactive properties across **Total Properties** and **Vacant Units**; do not invent a new rule without approval.

*Late Fee Amount:*

- Configure the late fee directly on the Leases page via a single **Late Fee Amount ($)** field: default `$0` for existing and new leases; zero and positive fixed amounts allowed; empty and negative rejected.
- Do not require the landlord to create or select a late-fee policy. Remove the landlord-facing **Late Fee Policies** management section from Settings, and remove **Add Policy** / **Select Policy** from the lease workflow.
- No legacy fee-policy fallback for new notifications; preserve historical financial records and applicable fee-authorization safeguards; keep `FEE_AUTO_POST_ENABLED=false`; capture actual late-fee changes in `AuditLog` for the future Ledger.

*Ledger coverage (during INC-10):*

- The dedicated Ledger remains mandatory under INC-12; **Settings → Recent activity is not a substitute**.
- Preserve operational audit coverage during INC-10 so rent changes, late-fee changes, lease changes and outstanding-balance operations remain available to the future Ledger.

*Scope and simplicity:*

- Do not reopen INC-09 for the minor dashboard-layout corrections above; fold them into INC-10.
- Do not introduce unnecessary configuration options, infrastructure, duplicate data models, payment-tracking requirements or accounting complexity.

### INC-11 — Lease expiration timing (FR-06)

**Accepted requirements (as clarified 2026-12-01)**

- Change lease-expiration notifications to **three calendar months** before expiration. Use calendar-month arithmetic (`addMonthsToDateOnly_`, `src/notifications/Calendar.gs:36-63`, with month-end clamping), never a fixed 90-day or 60-day interval.
- Apply the same three-calendar-month rule consistently to:
  - renewal reminder scheduling — `RENEWAL_LEAD_MONTHS_` (`src/notifications/Calendar.gs:13`) and `renewalReminderDate_` (`src/notifications/Calendar.gs:73-77`);
  - notification eligibility and preview/retry dates — `determineDueNoticeTypes_` (`src/notifications/Calendar.gs:90-110`), the renewal branch in `src/notifications/Eligibility.gs:871-878`, and the `LEASE_RENEWAL` reference date in `src/notifications/EmailTesting.gs:474-482`;
  - email and SMS templates and previews wherever a lead time or expiration window is described (the current templates carry no explicit month/day count, but previews must remain consistent);
  - the dashboard metric — currently `countExpiringLeasesWithinMonths_(..., 2)` (`src/services/Dashboard.gs:496`);
  - the Needs attention section — currently `buildDashboardExpiringLeases_` with `DASHBOARD_EXPIRING_NEAR_DAYS_ = 60` and `DASHBOARD_EXPIRING_FAR_DAYS_ = 90` (`src/services/Dashboard.gs:11-12, 298-347`) and the `LEASE_EXPIRING` copy "expiring within 60 days" (`src/ui/Index.html:1539-1540`);
  - relevant lease filters and navigation;
  - documentation and tests, including the labels pinned in `tests/ui.test.mjs` (`tests/ui.test.mjs:676, 1008`).
- **One population, one count.** The dashboard metric and the Needs attention section must share one eligibility predicate and the same reference date, so they report consistent counts for the same lease population. The current code diverges:
  - the metric excludes `RENEWED`, `SIGNED`, `TERMINATED` and superseded leases but counts `DECLINED`;
  - `renewal_action_needed` excludes `RENEWED`, `SIGNED` and superseded but counts `DECLINED` and `TERMINATED`;
  - notification eligibility treats `RENEWED`, `DECLINED`, `TERMINATED`, `SIGNED` and superseded as a closed renewal (`src/notifications/Eligibility.gs:875-878`).
  INC-11 must adopt a single shared predicate. The narrowest reconciliation consistent with notification eligibility is: lease status `ACTIVE`, valid future end date, end date no later than three calendar months after the reference date, and renewal status not `RENEWED`/`SIGNED`/`DECLINED`/`TERMINATED` and not superseded. The dashboard metric and Needs attention must then be equal for the same reference date; a test must assert that equality directly rather than comparing two separately derived numbers.
- Preserve the approved calendar-month boundary and month-end handling rules. `addMonthsToDateOnly_` clamps an impossible target day to the target month's last day (for example, 31 May minus three months is 28 February, or 29 February in a leap year). No fixed-day approximation.
- Transition/recovery for leases already inside the new window; docs/tests.
- **Regression oracle regeneration** (baseline fixture review gate); preserve the approved **independent fixture review** requirement (D4): derive the expected three-month reminder dates independently, cover month-end and leap-year behavior, produce an exact old-vs-new comparison of expected notifications and runs, demonstrate that upcoming-rent and late-payment decisions are unaffected, preserve the original baseline in Git history, and obtain explicit approval before replacing the fixture baseline. Do not regenerate expected results solely from the implementation under test.
- **Rollback:** single constant revert + fixture re-pin.
- **Review:** standard owner review; fixture change reviewed separately.

**Additional owner clarifications (approved 2026-12-01)**

*Three-calendar-month consistency — no mixed windows:* replace the current two-calendar-month metric and the 60/90-day Needs attention calculation with the same three-calendar-month rule. Do not retain a 60-day attention item, a two-month card label, or a fixed 90-day substitute. The metric card label, attention text, filters and documentation all describe the same three-calendar-month window.

*Dashboard financial metric terminology (calculations preserved):*

- Rename the cards and all matching labels/docs:
  - **Total Monthly Rent → Expected Monthly Rent** — the full contractual monthly rent (Total Rent, `rent_cents`) for applicable leases in the selected reporting period.
  - **Monthly Tenant Rent → Expected Tenant Rent** — the combined monthly tenant contributions (`tenant_rent_cents`) for applicable leases.
  - **Total Outstanding Rent → Recorded Outstanding Rent** — the landlord-recorded unpaid rent for the selected reporting period, excluding late fees.
- These metrics do **not** necessarily represent rent due specifically on the first day of the month, confirmed rent collections, or total historical receivables. Preserve that distinction in labels, attention copy and documentation without adding technical captions to the cards.
- Preserve the existing financial calculations (`sumApplicableLeaseRent_` and `buildPrimaryMetrics_`, `src/services/Dashboard.gs:465-593`) unless a genuine defect is verified. Do not change the approved INC-10 formulas.
- Current labels to replace: `Total monthly rent`, `Monthly tenant rent` and `Total outstanding rent` (`src/ui/Index.html:1628-1636`); update the tests that pin them (`tests/ui.test.mjs:669-671, 737-741, 1941`) and the matching README/PRD/architecture wording when INC-11 is implemented.

*Zero, explicit-zero, partial and stale outstanding-rent reporting (verified against current code):*

- Current behavior for a period such as December 2026:
  - `latestOutstandingRentByTenant_` keeps one latest snapshot per tenant for the period (`src/services/OutstandingRent.gs:54-73`).
  - `buildPrimaryMetrics_` iterates the tenant list; a missing snapshot is skipped, an unparseable amount is skipped, and only a parseable positive amount increments the recorded total and the late-tenant count (`src/services/Dashboard.gs:465-505`). A positive but stale snapshot still contributes to the displayed total; an invalid amount does not.
  - `buildOutstandingRentStatus_` distinguishes `NO_BALANCES` (no tenant-linked snapshot recorded), `NEEDS_UPDATE` (stale or invalid positive entries) and `CURRENT` (`src/services/Dashboard.gs:605-650`).
  - The UI shows "—" for both recorded-outstanding cards when the status is `NO_BALANCES`; otherwise it shows the computed total and count (`src/ui/Index.html:1617-1639, 1661-1669`).
- Therefore a displayed **$0.00 / 0** requires at least one tenant-linked snapshot for the period and no positive parseable tenant-linked amount — typically explicit zero records (paid in full), possibly alongside invalid entries; tenants with no entry are simply not counted or warned. It does **not** prove that every tenant paid, and it is distinct from the `NO_BALANCES` "—" state. A positive but stale snapshot raises the total and triggers the update warning.
- INC-11 must use accurate labels and concise, actionable warnings so that:
  - no recorded balances, explicit zero balances, positive recorded balances, partial coverage and stale/invalid balances are not conflated;
  - a missing record is never presented as confirmation that a tenant paid;
  - partial coverage is not presented as a complete portfolio total;
  - the landlord is **not** required to create a zero-balance record for every tenant to keep the simple outstanding-rent workflow working;
  - no new accounting, payment-tracking or reconciliation system is introduced, and existing calculations are preserved unless a genuine defect is verified.
- Exact warning copy and placement are part of the INC-11 implementation, under Needs attention, and must remain concise and nontechnical.

*Dashboard presentation:*

- Arrange the eight metric cards in a balanced responsive layout: four columns × two rows at suitable desktop widths, with mobile usability preserved. The current `.dashboard-summary` uses `repeat(auto-fit, minmax(13rem, 1fr))` (`src/ui/Index.html:263`), which does not guarantee four columns; replace it with an explicit responsive layout.
- Keep all actionable warnings under **Needs attention**. Correct "15 leases needs a Tenant Rent amount" to "15 leases are missing Tenant Rent amounts." (with correct singular/plural handling) in `src/ui/Index.html:1671-1678`.
- Preserve useful navigation actions (for example, the existing Update balances / Review leases buttons) and avoid duplicate warnings or unnecessary technical descriptions.

*Scope restrictions (INC-11):*

- Do not change the approved INC-10 financial formulas.
- Do not introduce mandatory payment tracking.
- Do not introduce a Government Rent field.
- Do not add a Total Rent Received metric without authoritative collection data.
- Do not reintroduce late-fee policy management.
- Do not implement the Ledger or Notification Reports prematurely.
- Do not modify protected fixtures without the approved independent derivation and authorization process (D4).
- Do not enable delivery or deploy without explicit authorization.

### INC-12 — Operational visibility (FR-05, FR-07)

> **Implementation status (2026-12-01):** **IMPLEMENTED** on branch `inc-12-ledger-notifications` (INC-12 owner authorization 2026-12-01). Evidence, the failure-injection matrix and reviewer verdicts are in `docs/INC-12-REPORT.md`. No deployment, live delivery, provider call, Script Property change or automatic fee posting occurred.

- Dedicated **Ledger** and **Notifications** tabs are mandatory. The Settings "Recent activity" panel is not a substitute for the Ledger.
- Ledger tab (read-only, search/filter/sort/export, plain-language rendering) and Notifications reporting tab (report RPC, summary counts, filters, CSV export).
- Preserve complete operational audit coverage for properties, tenants, leases, outstanding rent, rent changes, late-fee changes and reminder pauses (reminder pauses remain INC-13).
- Address the known business-write/audit-write consistency limitation with the smallest reliable solution: business rows and their audit rows are separate spreadsheet writes under the same script lock, so an unexpected failure between the two can leave a mutation without its audit row. Do not introduce new infrastructure or a competing audit system.
- Do not fabricate missing historical audit records.
- **Rollback:** new tabs/RPCs only; no data-model change. (INC-12 adds no schema column and no Script Property; the durable operation markers reuse the existing `AuditLog`.)
- **Review:** standard owner review; privacy/redaction review for exports and audit coverage.

### INC-13 — Production hardening (§5.1–5.8)

> **Implementation status (2026-12-03):** **MERGED** (PR #32, merge `d68353d`) with DEV manual acceptance pending, under the INC-13 owner authorization. Evidence, traceability, reviewer verdicts and the manual DEV checklist are in `docs/INC-13-REPORT.md`. No deployment, trigger, Script Property change, provider call or live delivery occurred.

- Tenant reminder pauses/resume (+ Ledger capture).
- Scheduler safety; production scheduler installation/removal; missed-run recovery procedure; env isolation verification; targeted security work; email/SMS pilot acceptance; real-data migration; rollback/recovery rehearsal.
- Track the pre-existing `createBackup` audit-persistence defect for correction during backup and recovery validation: `createBackup` builds a `BACKUP_CREATED` entry via `recordBackupInAuditLog_` but discards the return value and never appends it (the actor is also not resolved to the owner email). Do not fabricate the missing historical rows.
- **Review:** full owner authorization (any live delivery/trigger/deployment is separately authorized, never inferred).

> The specification's grouping (A–E) is adopted with one ordering note: the audit-capture work of FR-05 is pulled forward into INC-09/10/11 rather than deferred to the Ledger-UI increment.

---

## 12. Owner decisions — status and record (reviewed 2026-11-28)

| Decision | Topic | Scope | Status |
|---|---|---|---|
| D1 | Late-payment amount source | FR-03 (INC-10) | **Resolved** — approved |
| D2 | Rent data ownership / UX | FR-03 (INC-10) | **Resolved** — approved with clarification |
| D3 | Late Fee Amount model (single mandatory amount) | FR-02 (INC-10) | **Resolved** — approved (revised 2026-11-28) |
| D4 | Renewal oracle / fixture regeneration | FR-06 (INC-11) | **Resolved and applied** — INC-11 owner authorization 2026-12-01 |
| D5 | Tenant-reminder pause model | §5.1 (INC-13) | **Resolved** — approved 2026-11-29 |

### D1 — Late-payment amount source — **Resolved (approved)**

Preserve the existing landlord-entered outstanding-rent workflow as the primary operational source. Authoritative rules:

- Upcoming Payment Reminder Amount = Tenant Rent.
- Unpaid Rent = `max(0, Total Rent − Total Payments Received)`.
- Late-Payment Notification Amount = Unpaid Rent + Applicable Outstanding Late Fee.
- Where the landlord directly records verified outstanding rent: Late-Payment Notification Amount = Verified Outstanding Rent + Applicable Outstanding Late Fee.

The manually entered outstanding-rent amount represents unpaid rent **excluding** late fees. The landlord must not be required to enter individual payments or maintain separate tenant/government payment records. Preserve existing reconciled-payment capabilities where appropriate, but do not introduce mandatory payment tracking. If verified outstanding rent and reconciled payment information conflict, do not silently select an amount — require reconciliation before sending an affected notification. Do not invent payment records, assume missing balances are zero, double-count late fees, or modify historical financial records. Preserve existing fee-authorization safeguards and ensure government payment delays are not misrepresented as personal tenant debt.

### D2 — Rent data ownership / UX — **Resolved (approved with clarification)**

Rent amounts may continue to reside on the Lease record as the authoritative source of truth. Internal data ownership: retain `rent_cents` as **Total Rent**; introduce `tenant_rent_cents` as **Tenant Rent**. The landlord-facing requirement is unchanged:

- Replace the existing Rent column on the Tenants page with exactly two columns: **Tenant Rent** and **Total Rent**.
- Both amounts must be accessible and enterable through the existing tenant add/edit workflow.
- Do not restrict rent entry exclusively to the Leases page; do not force navigation to another page.
- Do not duplicate independently editable rent values across Tenant and Lease records (single authoritative store).
- Do not display a Government Rent field; do not introduce a separate rent management page.

Distinguish internal data ownership from the landlord-facing workflow.

### D3 — Simplified Late Fee Amount — **Resolved (approved, revised 2026-11-28)**

A single, mandatory, nonnegative monetary **Late Fee Amount** is associated with each lease. This supersedes the prior tri-state model (empty = fall back to legacy policy; `0` = explicit suppression; `> 0` = fixed), which is withdrawn as unnecessary complexity.

**Business rules**

- Zero means no new late fee applies.
- A positive amount is the configured fixed late fee.
- Empty values are not supported; negative values are not permitted.
- Percentage-based late fees are not supported in the production workflow.
- Do not fall back to a legacy fee policy to determine the late fee for new notifications.

**Default and migration**

- Initialize the new Late Fee Amount field to zero for existing leases.
- Default to zero for new leases.
- No empty/unset state; no tri-state semantics.
- Do not automatically migrate legacy policy amounts into the new field.
- Preserve existing historical financial and audit records.
- Landlord verification of lease late-fee amounts is a production-activation prerequisite.

**User interface (Leases page)**

- A simple editable **Late Fee Amount ($)** field, default `$0.00`, with the instruction "Enter 0 if no late fee applies."
- Remove the landlord-facing Add Policy / Select Policy complexity.
- Remove the landlord-facing **Late Fee Policies** management section from Settings.
- Do not expose legacy-policy fallback or percentage configuration.

**Notification calculations** — unchanged formulas; the "applicable outstanding late fee" is the configured per-lease Late Fee Amount, subject to fee eligibility and authorization safeguards:

- Upcoming Payment Reminder Amount = Tenant Rent.
- Unpaid Rent = `max(0, Total Rent − Total Payments Received)`.
- Late-Payment Notification Amount = Unpaid Rent + Applicable Outstanding Late Fee.
- Verified Outstanding Rent path = Verified Outstanding Rent + Applicable Outstanding Late Fee.

Do not double-count previously assessed fees; do not erase legitimately incurred historical fees when the currently configured amount becomes zero. Keep `FEE_AUTO_POST_ENABLED=false`; no automatic financial charge posting.

**Internal architecture** — during INC-10, review whether the existing fee-policy infrastructure remains necessary for the simplified production workflow, and recommend the smallest reliable implementation that (a) uses one authoritative per-lease late-fee amount, (b) avoids competing late-fee calculation mechanisms, (c) preserves historical financial records, and (d) preserves existing financial authorization and eligibility safeguards. Do not retain legacy complexity solely for synthetic development-data backward compatibility, and do not destructively remove existing financial infrastructure without an impact assessment and separate approval.

**Ledger integration** — every actual change to a lease's Late Fee Amount is recorded in the Ledger with lease identifier, associated tenant, previous amount, new amount, timestamp, actor and operation description. Unchanged saves must not generate misleading modification events. The initial schema migration is documented separately, and system-initialized defaults are not misrepresented as landlord-entered values.

**Testing (INC-10)** — see §2 FR-02 for the minimum verification set (zero default; new-lease default; zero/positive accepted; negative/empty rejected; no legacy fallback; per-lease isolation; correct fee in late-payment notices; zero introduces no fee; historical fees intact; no double-count; authorization safeguards effective; Ledger capture; no auto-posting).

### D4 — Renewal oracle and fixture changes — **Resolved in principle (INC-11)**

Changing the lease-expiration reminder from two to three calendar months legitimately changes expected notification dates. Requirements: independently derive the expected three-month reminder dates; cover month-end and leap-year behavior; produce an exact comparison of old vs proposed expected notifications and runs; demonstrate unrelated upcoming-rent and late-payment notifications remain unaffected; preserve the original fixture baseline in Git history; obtain independent review of the expected results; do not regenerate expected results solely from the implementation under test; do not weaken fixture integrity checks; obtain explicit approval before applying the fixture baseline replacement. **This is not authorization to modify fixtures during INC-09.**

### D5 — Tenant-reminder pause model — **Resolved (approved 2026-11-29)**

**Decision.** A simple tenant-level reminder pause with an optional resume date and reason, applying to both email and SMS. This supersedes the earlier open options and adopts option (a).

**Business rules**

- Pause is tenant-scoped and suppresses all channels (email and SMS).
- The pause reason is required; the resume date is optional.
- Pause is indefinite by default; an optional resume date auto-resumes eligibility once the date is reached.
- Pause/resume are audited with the actor, reason and affected tenant.
- Pause is enforced at eligibility time and revalidated at dispatch time, so a tenant paused after a preview is not sent. No auto-post and no delivery activation.

**Implications.** Add `Tenants.reminders_paused` (boolean), `reminders_paused_reason` (text) and `reminders_paused_until` (date) during INC-13; add a shared pause guard in the eligibility path with a new suppression reason (e.g. `TENANT_REMINDERS_PAUSED`). The README's `T-007`/`T-016` preferences fold into this single tenant-level mechanism.

### INC-09 authorization consequence

D3 (FR-02/INC-10) and D5 (§5.1/INC-13) do not affect INC-09's scope, schema, security, data integrity or acceptance criteria. With D1–D5 now resolved, INC-09 (FR-01, FR-04, FR-08) proceeds under the repository's engineering and review procedures.

---

## 13. Traceability matrix

| Req | Existing implementation | Gap | Proposed change | Primary files | Increment | Status |
|---|---|---|---|---|---|---|
| FR-01 | `Properties` schema + `listProperties_` + tenant linkage | No create/edit/deactivate; no unit/active/updated_at; no property duplicate guard; no audit | Add property CRUD, unit/active/updated_at, duplicate guard, Ledger capture | `Schema.gs`, `TenantLease.gs`, `Code.gs`, `Index.html` | INC-09 | **Implemented and ACCEPTED** (INC-09, merged `6829868`, accepted 2026-11-30) |
| FR-02 | Policy-based fees (`saveFeePolicy_`, `late_fee_policy_id`) | No per-lease fixed amount; zero rejected; policy complexity on lease page | Add mandatory nonnegative `late_fee_cents` (default 0); replace selector with `Late Fee Amount`; `late_fee_cents` authoritative, no legacy-policy fallback | `Schema.gs`, `LateFee.gs`, `OutstandingRent.gs`, `Validation.gs`, `Index.html` | INC-10 | **Implemented and ACCEPTED** (INC-10, merged `2dda6f4`, accepted 2026-12-01) |
| FR-03 | Single `rent_cents`; snapshot overdue; upcoming uses full rent | No tenant/total split; no zero-tenant suppression; no Total-Rent−payments path; no subsidized guards | Add `tenant_rent_cents` (retain `rent_cents`=Total); upcoming=tenant rent; late-payment semantics + guards | `Schema.gs`, `Validation.gs`, `Eligibility.gs`, `Templates.gs`, `Import.gs` | INC-10 | **Implemented and ACCEPTED** (INC-10, merged `2dda6f4`, accepted 2026-12-01) |
| FR-04 | Independent `updated_at` columns | Always bumped (no change detection); not displayed/sortable | Change detection; display + sort | `TenantLease.gs`, `Index.html` | INC-09 | **Implemented and ACCEPTED** (INC-09, merged `6829868`, accepted 2026-11-30) |
| FR-05 | `AuditLog` + `getAuditLog` | No Ledger tab; no plain-language/filter/export; partial-write/audit risk | Dedicated Ledger tab, filtered/paginated read, plain-language rendering, CSV; durable operation journal + bounded recovery | `Reporting.gs`, `Operations.gs`, `TenantLease.gs`, `Code.gs`, `Index.html` | INC-12 | **ACCEPTED** (owner acceptance 2026-12-02; merge `542dbd9`, final `main` `7f293c8`; see `docs/INC-12-REPORT.md`); reminder pauses are implemented in INC-13 |
| FR-06 | `RENEWAL_LEAD_MONTHS_ = 2`; 60/90-day attention window; two-month metric label | Wrong lead time; metric and attention populations disagree; oracle pinned to 2mo | Constant→3 and one shared three-calendar-month predicate across scheduling, eligibility, previews, metric, attention and filters; oracle regeneration; transition; dashboard terminology and zero/partial outstanding-rent reporting clarifications | `Calendar.gs`, `Eligibility.gs`, `Dashboard.gs`, `OutstandingRent.gs`, `Index.html`, `test-data/*`, `tests/*` | INC-11 | **ACCEPTED** (owner acceptance 2026-12-01; PR #29, merge `b3419dc`; protected fixtures applied) |
| FR-07 | `SendLog`/`RunLog` + `getRecentReminders` | No reporting tab; no full report/summary/filters/export | `getNotificationReport_` + Notifications tab + CSV | `Reporting.gs`, `Code.gs`, `Index.html` | INC-12 | **ACCEPTED** (owner acceptance 2026-12-02; evidence in `docs/INC-12-REPORT.md`) |
| FR-08 | Four tiles + diagnostic exceptions/notes | Named diagnostics present; missing business metrics | Remove/relocate diagnostics; add metrics | `Dashboard.gs`, `Index.html` | INC-09 | **Implemented and ACCEPTED** for INC-09 scope (INC-10/11/12 metrics pending) |

---

## 14. Updated production-readiness checklist (delta)

- [ ] Properties CRUD, Tenant/Total Rent, and Late Fee Amount are enterable through the UI (FR-01/02/03).
- [ ] Tenant/Lease Last Updated displayed and only bumped on real changes (FR-04).
- [ ] Dedicated Ledger tab records all business mutations (FR-05).
- [ ] Lease-expiration reminders at three months; owner-reviewed transition for affected leases (FR-06).
- [ ] Dedicated Notifications tab with accurate statuses, summaries, filters, export (FR-07).
- [ ] Dashboard simplified; diagnostics relocated; Tenant vs Total Rent totals reconcile (FR-08).
- [ ] Tenant reminder pauses implemented and enforced (5.1).
- [ ] Production scheduler, missed-run recovery, env isolation, email/SMS pilot acceptance, real-data migration, rollback rehearsal (5.2–5.8).
- [ ] PRE-01–PRE-10 gates still open as recorded in `docs/READINESS-CHECKLIST.md` (unchanged by this plan).

## 15. Revised production GO/NO-GO

**NO-GO for any live delivery, trigger, deployment, scope addition, provider call, or automatic fee posting** — unchanged and re-confirmed. Delivery remains `DISABLED` end-to-end. FR-01–FR-08 are product/UI/calculation enhancements that do not, by themselves, enable delivery; live activation is a separate, explicitly authorized step requiring PRE-01–PRE-10 and the owner decisions in §12.

---

## 16. Final summary

**Executive assessment.** The codebase is in strong shape: 735/735 local tests pass, the owner-gated RPC surface is clean, and an append-only, redacted `AuditLog` plus a single deterministic notification engine already provide most of the foundation FR-01–FR-08 need. The eight requirements are product-layer changes on top of existing infrastructure, not a rebuild. None requires new OAuth scopes, infrastructure, or a delivery activation.

**Major findings.**

1. **FR-03 is the highest-risk change** and the only one with a genuine unresolved business rule (the `Total Rent − payments` overdue formula vs the preserved snapshot workflow — §12 D1).
2. **FR-06 combines a small timing change with a heavy test/oracle consequence and an expanded dashboard scope**: the renewal schedule is driven by a single constant, but three-calendar-month consistency also touches eligibility, previews, the dashboard metric, Needs attention and filters, and changing it shifts the pinned 300/300 decision oracle and requires a separately reviewed baseline fixture regeneration. The INC-11 clarifications add dashboard terminology, zero/partial outstanding-rent reporting and presentation work; they must not alter the INC-10 formulas.
3. **FR-05 and FR-07 are mostly UI/API layers** over data that already exists (`AuditLog`, `SendLog`/`RunLog`); the real work is plain-language rendering, filters, and CSV export, plus folding audit capture into every earlier increment.
4. **FR-02 and FR-04 are narrow and well-scoped**: one new per-lease column + one new rent column + a change-detection guard.
5. **FR-01** reuses the existing `Properties` schema and `listProperties_`; only the write path and unit/active/updated_at fields are missing.
6. **A factual correction:** monthly rent already lives on the **Lease** record, so FR-03's "Tenants page" rent columns belong on the lease form/table (with derived display on the tenant view), consistent with the spec's own "retain rent_cents as Total Rent" guidance (§12 D2).

**Recommended implementation sequence.** INC-09 (FR-01/04/08 core usability) → INC-10 (FR-02/03 financial + notification) → INC-11 (FR-06 timing + oracle) → INC-12 (FR-05/07 operational visibility) → INC-13 (production hardening). `financial-integrity-reviewer` is mandatory for INC-10.

**Mandatory production blockers.** All §5.1–5.8 blockers remain open (production scheduler/trigger not installed; missed-run and operation-recovery corrections implemented but not reviewed/re-accepted; email/SMS external approvals pending; PRE-01 onboarding template not completed). No live delivery or activation is authorized by this plan.

**Financial and notification risks.** Tenant/Total Rent migration must not assume existing rent implies a verified tenant portion; the overdue formula must not invent payments or double-count fees; subsidized balances must not be misrepresented as personal debt; the three-month renewal change must not retroactively or repeatedly send.

**Decisions requiring owner approval.** D1 (late-payment formula scope — resolved), D2 (rent lives on lease — resolved), D3 (simplified Late Fee Amount — resolved, revised 2026-11-28), D4 (fixture/oracle regeneration — resolved in principle, separate review at INC-11), D5 (tenant-level pause — resolved 2026-11-29).

**Recommended next action.** D1, D2, D3, D4 and D5 are resolved. **INC-09 (FR-01, FR-04, FR-08) is ACCEPTED** (owner acceptance 2026-11-30). **INC-10 (FR-02, FR-03) is ACCEPTED** (owner acceptance 2026-12-01; merged PR #28, merge `2dda6f4`; 810 Node + 15 Python = 825 tests). **INC-11 (FR-06) is ACCEPTED** (owner acceptance 2026-12-01; PR #29, merge `b3419dc`; 835 Node + 15 Python = 850 tests) with its protected-fixture baseline applied. **INC-12 (FR-05, FR-07, audit integrity and late-fee explanation) is ACCEPTED** (owner acceptance 2026-12-02; PR #30, merge `542dbd9`, final `main` `7f293c8`). **INC-13 (§5.1–5.8 production hardening) is MERGED** (PR #32, merge `d68353d`, 2026-12-03) with DEV manual acceptance pending; its evidence is in `docs/INC-13-REPORT.md`. No live delivery, deployment, trigger installation, scope addition or fee auto-posting is authorized by this plan.
