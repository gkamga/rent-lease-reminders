# INC-00 completion report

**Date:** 2026-11-20 · **Version:** `0.0.0-inc00` · **Scope:** INC-00 only

The project foundation is implemented. The approved Google Apps Script + Google Sheets architecture is preserved. This increment provides an owner-only landing page, authenticated health/version output, local/CI validation, configuration inventories, and security safeguards. No Google project, workbook, deployment, provider adapter, trigger, schema/import, ledger, or INC-01 feature was created.

## Files created or modified

Modified:

| Files | Change |
|---|---|
| `README.md` | Actual layout; install/test/deploy commands; isolation, quota constraints and limitations |
| `test-data/README.md` | Correct `test-data/csv/` workflow, working-directory independence and isolated generation |
| `test-data/generate_synthetic_data.py` | `--output-dir`, default script-relative paths, creation of missing output directories; generation rules unchanged |
| `test-data/validate_synthetic_data.py` | `--data-dir`, optional `--report`, read-only default and rejection of assertion-disabled execution; validation rules unchanged |

Created:

| Files | Purpose |
|---|---|
| `package.json`, `package-lock.json`, `eslint.config.mjs`, `.node-version` | Pinned development tools, Node test runner and check commands |
| `.editorconfig`, `.gitattributes`, `.gitignore` | Editor conventions, byte-preserved fixture handling, secret/private-data exclusions |
| `.clasp.json.example`, `.clasp.prod.json.example`, `.claspignore` | Explicit DEV/PROD targets; application-only upload allowlist |
| `config/dev.script-properties.json.example`, `config/prod.script-properties.json.example` | Separate placeholder-only, send-disabled property inventories |
| `src/appsscript.json`, `src/Code.gs` | V8 manifest, owner-only access, identity-only scope, landing and health entry points |
| `src/config/Config.gs`, `src/security/Auth.gs`, `src/ui/Index.html` | Private fail-closed config/auth helpers and minimal owner landing page |
| `src/services/.gitkeep`, `src/notifications/.gitkeep`, `src/integrations/.gitkeep` | Architecture directories reserved without later-increment implementations |
| `scripts/check_python.py`, `scripts/install-hooks.mjs`, `scripts/security_scan.py` | Syntax validation, local hook setup and offline repository/index scanning |
| `.githooks/pre-commit`, `.github/workflows/validate.yml` | Staged-content commit guard and CI checks without deployment credentials |
| `tests/foundation.test.mjs`, `tests/tooling.test.mjs`, `tests/helpers/apps-script.mjs` | Owner/config/health tests, failing privileged-service fakes and real clasp local checks |
| `tests/python/test_fixtures.py`, `tests/python/test_security.py` | Isolated tool/regeneration tests and security/index/hook regression tests |
| `test-data/fixture-integrity.json` | SHA-256 inventory of the 23 original validated data/oracle/workbook/evidence files |
| `docs/CONFIGURATION.md`, `docs/DEPLOYMENT.md`, `docs/READINESS-CHECKLIST.md`, `docs/INC-00-REPORT.md` | Secret inventory, owner procedures, PRE-01–PRE-10 tracking and this report |

The original requirements/architecture/implementation-plan documents, all 19 canonical CSVs, Excel workbook, scenario/manifest JSON, and recorded validation results were preserved. No validated data was changed to make tests pass.

## Verification results

Environment: macOS, Node.js `26.13.0`, npm `11.20.0`, Python `3.13.1`. CI is configured for Node 24/Python 3.13; no hosted CI run is claimed.

| Check | Result |
|---|---|
| `npm ci --ignore-scripts --offline --no-audit --cache /private/tmp/rent-lease-npm-cache` | PASS: clean installation from the committed lockfile; 334 development packages |
| `npm run lint` | PASS: ESLint and syntax parsing of six Python files |
| `npm test` | PASS: **28 Node tests + 15 Python tests = 43 tests**, no skips |
| `npm run validate:data` | PASS: existing independent validator; 50 tenants, 47 active, 51 leases, 210 charges, 184 payments, 184 allocations, 300 expected notifications |
| Isolated deterministic regeneration | PASS: all 19 generated CSVs byte-identical to originals; generated scenarios equal originals; generated manifest paths resolve |
| Working-directory/path checks | PASS: default/explicit paths from repository, fixture and unrelated directories; absent generator output directories are created |
| Corrupted-copy and optimized-validator checks | PASS: corruption rejected; `-O` cannot silently bypass assertions |
| `npm run security:scan` | PASS: secret/contact/private-export scan and all 23 protected fixture hashes |
| `npm audit --json` | PASS: **zero vulnerabilities at every severity** |
| Clasp startup and both targets' local file listing | PASS: exactly the five application files selected; no fixtures, tests, examples, or credentials |

`npm run check` combines lint, both test suites, independent dataset validation, and the repository scan. No tests contact mail/SMS providers or access Google records. The 20 future business scenarios remain specifications for later increments; this is not a claim that the entire MVP acceptance suite is implemented.

## Security evidence

- Both public entry points deny anonymous/non-owner callers, unavailable/blank active identity, wrong effective identity, and missing/placeholder admin configuration before template evaluation or privileged service access. The effective owner's identity alone never authenticates the caller.
- Health returns only safe status/version/environment and disabled delivery flags. Template values use Apps Script's contextual escaping. No contacts, tenant records, credentials, workbook IDs, project IDs, or raw property objects are exposed.
- Manifest access is `MYSELF`, execution is `USER_DEPLOYING`, and the only runtime OAuth scope is `userinfo.email`. No Sheet, Drive, external-request, mail, or trigger capability is requested.
- Live email/SMS and automatic-fee enablement are rejected in both DEV and PROD. There are no delivery adapters or scheduling triggers.
- The commit guard checks actual index blobs, including a dirty-index/clean-worktree case. Tests prove force-added OAuth/project config files, environment files, and exports are blocked; modified protected fixtures are rejected; an actual unsafe commit in an isolated repository fails and a safe commit succeeds. Findings withhold matched values.
- Private keys, common provider tokens, credential assignments, opaque generated values, non-synthetic emails/phones, possible SSNs, and unapproved data/binary exports are checked. Real records belong outside the checkout. Arbitrary personal names cannot be reliably detected automatically, so review of added prose/assets remains necessary.
- The latest clasp release required patched dependency overrides (`gaxios` 7.3.1, `zod` 4.6.6) to produce a clean audit. Local startup/file-listing paths are tested; actual Google synchronization remains an external smoke test.

## Acceptance and outstanding dependencies

| INC-00 exit criterion | Evidence/status |
|---|---|
| Local test runner works | Satisfied: 43 passing tests and combined validation command |
| Repository secret scan clean | Satisfied: offline repository/index guard, hook tests, pinned fixtures; dependency audit also clean |
| Deployment settings documented | Satisfied: owner-only manifest, separate targets/properties, scoped permissions, versioned DEV procedure and rollback |
| Anonymous/non-owner access cannot expose tenant data | Satisfied locally for every public endpoint; no tenant-data access exists. Actual Google deployment and signed-out/second-account verification remain mandatory before production |
| Versioned skeleton suitable for DEV | Version `0.0.0-inc00`; local source control record established as part of handoff. No remote publication or cloud deployment |

**INC-00 implementation and local acceptance criteria are satisfied.** External Google account setup, deployed access verification, and all relevant landlord PRE approvals remain pending in [READINESS-CHECKLIST.md](READINESS-CHECKLIST.md). They are not waived by local test results. No production-readiness claim is made.

Recommendation: review INC-00, then proceed to INC-01 in isolated DEV. Obtain PRE-01 (redacted actual Sheet and column definitions) before implementing actual-source migration mapping or modifying a real workbook. Synthetic-only development can use the current validated data. Keep all live delivery disabled. **INC-01 has not been started.**
