# Readiness and risk-gate record

**Recorded:** 2026-11-20 · **Updated:** 2026-11-22 · **Scope:** INC-00 through INC-06 · **Production sending:** disabled

Synthetic evidence supports foundation tests; it is not landlord approval, payment verification, legal review, or production migration evidence. No actual Google IDs, credentials, tenant records, or account approvals were supplied. The landlord/operator owns these decisions.

| Gate | Required input/approval | Current evidence/status | Blocked feature / safe fallback |
|---|---|---|---|
| PRE-01 | Redacted current Sheet, columns, example rows | **Partial:** validated synthetic CSVs/workbook/dictionary available; all 194 expected balances verified against computed ledger; actual source layout missing | Production mapping/migration blocked; develop against synthetic copy only |
| PRE-02 | Actual roster, units, contacts, permissions, active status | **Pending:** 50 fictional tenants only | No real recipient selection/import; flag missing fields later |
| PRE-03 | Signed lease dates, due days, monthly rent | **Pending:** synthetic terms only | No production charges or guessed rent/lease terms |
| PRE-04 | Lease/jurisdiction fee policy and approved wording | **Amount/timing confirmed:** fixed $150, due 1st, grace through the 5th, eligibility 6th (`America/New_York`); per-lease authorization still subject to verification | Candidate review only; fee posting disabled for leases without an authorized active policy |
| PRE-05 | Cleared-payment/reconciliation procedure | **Implemented:** `OPEN/READY` gate refuses READY while unresolved payments, active holds, or pending fee reviews exist; formal landlord sign-off still pending | No production overdue sending; gate enforced in code |
| PRE-06 | Sending account, display name, reply/contact details | **Pending:** no approved actual account/test contact | Email disabled; adapter deferred to INC-07 |
| PRE-07 | Twilio account, registered sender/campaign, opt-in/out process | **Pending:** no credentials/registration/consent | SMS disabled; adapter deferred to INC-08 |
| PRE-08 | Approved property timezone/sending-hour window | **Pending:** New York timezone matches fixtures only | No schedule installed; confirm before live scheduling |
| PRE-09 | Approved templates, test destinations, escalation/retry policy | **Pending:** test-only fixture templates | No live notices, retries, or provider test sends |
| PRE-10 | Restricted backup folder, ownership/access/retention | **Implementation complete:** backup/restore code present; requires Drive folder ID configured via Script Properties | No automated scheduled backup; manual backup through `createBackup()` RPC works |

## Foundation acceptance evidence

- [x] Architecture layout and pinned Node development tooling established.
- [x] Node/Python tests and independent fixture validation wired into `npm run check` and CI.
- [x] Existing CSVs, JSON oracles/evidence, and Excel workbook remain unchanged; hash inventory protects them.
- [x] Separate DEV/PROD target/property examples contain placeholders and disabled delivery flags.
- [x] Both public endpoints deny anonymous, non-owner, and unknown identities in local tests.
- [x] Owner-only deployment settings, workbook access, and identity scopes documented.
- [x] INC-02 local implementation verification: 166 Node + 15 Python tests pass; ALLOWALL framing removed; standalone `SHEET_ID` binding and template rendering fixed.
- [x] INC-04 implementation verification and merge: lease-scoped $150 late-fee policies, candidate review, dispute holds and the `OPEN/READY` gate implemented; 300 Node + 15 Python tests pass; historical $50 fees and the 194-balance oracle unchanged; merged to `main`. PRE-04, PRE-05 and D2 remain outstanding owner decisions.
- [x] INC-05 implementation and live verification: read-only owner dashboard composing the existing ledger, fee, hold and reconciliation services; 322 Node + 15 Python tests pass; 56/56 full read-only DEV checks plus 40/40 focused I5-06 checks passed on temporary deployments that were removed and the DEV project restored to main. I5-06 is fixed: a stored READY period with active blockers displays REVIEW REQUIRED with the blockers and affected tenants, and the stored reconciliation row is unchanged. INC-05 is technically accepted and merged to `main` (merge commit `df5e9c8`); PRE-01, PRE-04, PRE-05 and D2 remain open.
- [x] INC-06 implementation and isolated live verification: dry-run calendar, eligibility, template, idempotency and evidence engine; **300/300** channel decisions, **3/3** aggregate rows and **194/194** balances match; 424 Node + 15 Python tests pass; **63/63** read-only DEV checks passed on a temporary deployment that was deleted and whose project content was restored from `main`; the DEV workbook was unchanged. An isolated sandbox recorded five dry runs plus one failed-config run, wrote only `RunLog`/`AuditLog`, kept `SendLog` and financial tabs unchanged, reproduced idempotent behavior, and passed a two-session concurrency retest after a defect was fixed in `16bcd16`. PD-01/PD-07/PD-12 owner amendments implemented. No email, SMS, provider call, fee posting or production deployment exists. The I6-09 private, owner-gated trigger installer is implemented and covered by 24 tests. A real time-driven `dailyDispatcher_` invocation was verified in the isolated sandbox: it recorded `RUN-20261122-NONE-DRY` (`DRY_RUN_NO_WORKFLOW`) plus one redacted audit row, a repeat returned `already_recorded` with no new rows, `SendLog` stayed at 6 rows, every financial tab was unchanged, and all 3 test triggers were removed; the temporary sandbox runner was deleted and the sandbox source matches the branch. The standard `clasp run`/API path remains unavailable without owner-controlled GCP/OAuth setup, so no production trigger is installed. INC-07 has not started. INC-06 is technically accepted and merged to `main` (merge commit `e7f8015`); `npm run check` passes on the merged result. See the [INC-06 report](INC-06-REPORT.md).
- [x] Commit safeguards scan the index, reject forced-add credentials/exports, and block an actual unsafe temporary-repository commit in tests.
- [x] Landing/health exposes no tenant data, identities, secrets, workbook IDs, or script IDs.
- [ ] Owner configures actual separate Google projects/private workbooks.
- [ ] Owner completes DEV deployment and owner/signed-out/second-account checks, mandatory before production.
- [ ] Landlord supplies PRE-01 source sample before actual migration mapping in INC-01.

Unchecked account checks are external gates, not claims of Google deployment verification. INC-06 verification was read-only on a temporary DEV deployment; no dry-run evidence was written to the baseline workbook. PRE-08 (live scheduling window), PRE-09 (approved copy/test destinations/retry policy) and PD-15 (disposable workbook evidence) remain open before INC-07/INC-08 live delivery. Earlier foundation evidence is in the [INC-00 report](INC-00-REPORT.md) and [INC-01 report](INC-01-REPORT.md). Production source mapping requires PRE-01.
