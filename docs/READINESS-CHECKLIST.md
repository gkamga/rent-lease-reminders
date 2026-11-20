# Readiness and risk-gate record

**Recorded:** 2026-11-20 · **Scope:** INC-00 only · **Production sending:** disabled

Synthetic evidence supports foundation tests; it is not landlord approval, payment verification, legal review, or production migration evidence. No actual Google IDs, credentials, tenant records, or account approvals were supplied. The landlord/operator owns these decisions.

| Gate | Required input/approval | Current evidence/status | Blocked feature / safe fallback |
|---|---|---|---|
| PRE-01 | Redacted current Sheet, columns, example rows | **Partial:** validated synthetic CSVs/workbook/dictionary available; actual source layout missing | Production mapping/migration blocked; develop against synthetic copy only |
| PRE-02 | Actual roster, units, contacts, permissions, active status | **Pending:** 50 fictional tenants only | No real recipient selection/import; flag missing fields later |
| PRE-03 | Signed lease dates, due days, monthly rent | **Pending:** synthetic terms only | No production charges or guessed rent/lease terms |
| PRE-04 | Lease/jurisdiction fee policy and approved wording | **Pending:** test policies only | No fee posting or fee-inclusive notices; automatic fees rejected in INC-00 |
| PRE-05 | Cleared-payment/reconciliation procedure | **Pending:** fixture READY is simulated | No production overdue sending; readiness gate still required |
| PRE-06 | Sending account, display name, reply/contact details | **Pending:** no approved actual account/test contact | Email disabled; adapter deferred to INC-07 |
| PRE-07 | Twilio account, registered sender/campaign, opt-in/out process | **Pending:** no credentials/registration/consent | SMS disabled; adapter deferred to INC-08 |
| PRE-08 | Approved property timezone/sending-hour window | **Pending:** New York timezone matches fixtures only | No schedule installed; confirm before live scheduling |
| PRE-09 | Approved templates, test destinations, escalation/retry policy | **Pending:** test-only fixture templates | No live notices, retries, or provider test sends |
| PRE-10 | Restricted backup folder, ownership/access/retention | **Pending:** no folder/backup evidence | No cutover; backup/restore work starts in INC-01 |

## Foundation acceptance evidence

- [x] Architecture layout and pinned Node development tooling established.
- [x] Node/Python tests and independent fixture validation wired into `npm run check` and CI.
- [x] Existing CSVs, JSON oracles/evidence, and Excel workbook remain unchanged; hash inventory protects them.
- [x] Separate DEV/PROD target/property examples contain placeholders and disabled delivery flags.
- [x] Both public endpoints deny anonymous, non-owner, and unknown identities in local tests.
- [x] Owner-only deployment settings and identity-only runtime scope documented.
- [x] Commit safeguards scan the index, reject forced-add credentials/exports, and block an actual unsafe temporary-repository commit in tests.
- [x] Landing/health exposes no tenant data, identities, secrets, workbook IDs, or script IDs.
- [ ] Owner configures actual separate Google projects/private workbooks.
- [ ] Owner completes DEV deployment and owner/signed-out/second-account checks, mandatory before production.
- [ ] Landlord supplies PRE-01 source sample before actual migration mapping in INC-01.

Unchecked account checks are external gates, not claims of Google deployment verification. See the [INC-00 report](INC-00-REPORT.md) for local evidence. Review it before starting INC-01. Synthetic-only schema/import/backup work can follow review; production source mapping requires PRE-01. No INC-01 code is included.
