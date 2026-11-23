# INC-08 Step 1 — Implementation Report (SMS configuration gate)

**Status:** Step 1 **merged and closed** — PR #5, merge commit `3e49476` (2026-11-23).
**Baseline:** accepted `main` at `ff2d301` (INC-07 merged and closed).
**Branch:** `feature/inc-08-step1-sms-config`
**Date:** 2026-11-23

Step 1 adds a pure, fail-closed SMS configuration gate and additive health reporting. It makes **no network call**, writes no consent, sends no SMS, adds no adapter, dispatcher, planner, RPC, trigger or deployment, and does not change the manifest. In `DISABLED`/absent mode the application behaves exactly as the baseline.

---

## 1. Files changed and implementation summary

| File | Change |
|---|---|
| `src/notifications/SmsSettings.gs` | **New.** Pure SMS configuration module: mode constants, `resolveSmsMode_`, `buildSmsDeliverySettings_`, `buildSmsHealth_`/`readSmsHealth_`, property parsers, mode × `APP_ENV` matrix, flag consistency, independent kill switch (default ON), TEST recipient allowlist + tenant-overlap rejection, send window, country codes, pilot ids, per-run/day/month caps, monthly budget, conditional A2P brand-class/EIN tree, inbound-sync and status-sync configuration, enrollment flag. Frozen config; never returns a secret, an EIN value or a tenant number. |
| `src/config/Config.gs` | Parse `SMS_SEND_MODE`; **no early return on email `DISABLED`**; compose email and SMS modes; enforce the SMS mode matrix and flag consistency. All prior email rejections preserved when no SMS mode is configured. |
| `src/notifications/EmailSettings.gs` | Removed the blanket `SMS_ENABLED=false` requirement from `buildEmailDeliverySettings_`; `buildNotificationSettingsForMode_` now composes email and SMS independently (PD-40). Email behavior is otherwise unchanged. |
| `src/notifications/Settings.gs` | Removed `SMS_ENABLED` from the INC-06 live-flag list; added `smsEnabledModeConflicts_` so `SMS_ENABLED` is rejected only when SMS is unconfigured. The 300-decision oracle path (both channels disabled) is byte-identical. |
| `src/Code.gs` | Version `0.0.0-inc08`; `getHealth()` adds `smsDeliveryMode`, `smsEnabled`, `smsKillSwitch`, `smsBrandClass`, `smsBrandClassVerified`, `smsConsentSync` (`NOT_CONFIGURED`) and `smsCaps`. No send control. |
| `eslint.config.mjs` | Added the INC-08 SMS globals (new module). |
| `package.json` | Version `0.0.0-inc08`. |
| `tests/sms-settings.test.mjs` | **New.** 17 tests covering the full Step 1 matrix. |
| `tests/helpers/apps-script.mjs` | Added `SmsSettings.gs` to the source list. |
| `tests/tooling.test.mjs` | Added the new file to the push inventory; extended the static boundary check to assert `api.twilio.com` and `doPost` remain absent. |
| `tests/foundation.test.mjs` | Health response now asserts the additive SMS fields. |
| `tests/email-settings.test.mjs` | Replaced the blanket `SMS_ENABLED=true` email-conflict assertions with the cross-channel matrix. |
| `tests/trigger-installer.test.mjs` | Replaced the blanket `SMS_ENABLED=true` live-delivery assertion with SMS consistency and a valid-SMS-TEST trigger test. |
| `docs/CONFIGURATION.md` | Documented the SMS mode matrix, flag consistency, kill-switch default and property inventory. |

### Behavior

- **`DISABLED`/absent:** identical dry-run and email behavior; health adds fields only.
- **`TEST`:** DEV only; `SMS_ENABLED=true`, `SMS_LIVE_SEND_ENABLED=false`, `SMS_DRY_RUN_DEFAULT=true`; 1–3 allowlisted E.164 test recipients with no tenant overlap; credential presence required; no send path exists yet.
- **`LIVE`:** PROD only; approvals, a verified and consistent brand class, business identity, window, caps and budget validated. Step 1 still cannot send (no adapter/dispatcher).
- **Kill switch:** the independent `SMS_KILL_SWITCH` defaults **ON**; only an explicit `false` permits TEST/LIVE. `DISABLED` is unaffected.

---

## 2. Test results

`npm run check` exits 0:

- **Node:** 535 tests pass, 0 fail (baseline 514; +21; final count after the PR review corrections).
- **Python:** 15 tests pass.
- **Lint:** `eslint .` and `python3 scripts/check_python.py` pass.
- **Data validation:** `validate_synthetic_data.py` passes.
- **Security scan:** `PASS (127 files; protected fixtures unchanged)`.

Regression locks preserved: **300/300** fixture channel decisions, **3/3** aggregate run rows, **194/194** financial balances — all unchanged (asserted by the existing oracle suites).

---

## 3. Configuration matrix results

Mode × environment (all 6 cells): `DEV`+`DISABLED` ✓, `DEV`+`TEST` ✓, `DEV`+`LIVE` ✗ (`SMS_MODE_NOT_PERMITTED`), `PROD`+`DISABLED` ✓, `PROD`+`TEST` ✗ (`SMS_MODE_NOT_PERMITTED`), `PROD`+`LIVE` ✓ (validated only).

Flag consistency per mode (DISABLED/TEST/LIVE) verified, including absent/malformed/conflicting values failing closed. Settings-tab vs Script-Properties disagreement fails closed. Kill switch true/false/invalid and default-ON verified. TEST recipients (missing, too many, malformed, duplicate, tenant overlap) verified. LIVE window (valid, inverted, malformed, outside-window, unresolvable time zone) verified. Caps/budget defaults and bounds verified. Brand-class tree: every row of the §4.3 EIN/legal-status tree verified (registered entity + EIN → Low-Volume Standard/Standard; sole proprietor without EIN → Sole Proprietor; sole proprietor with EIN → Standard classes; EIN + Sole Proprietor and unverified classes refused). Email × SMS independence verified across DISABLED/TEST/LIVE combinations.

---

## 4. Static security/scope verification

- `SmsSettings.gs` contains no `UrlFetchApp`, `MailApp`, `Twilio`, `twilio`, `api.twilio.com`, credential value or `doPost` (asserted by `tests/tooling.test.mjs`).
- `src/appsscript.json` is unchanged — no new OAuth scope.
- No schema migration, no new Sheets tab, no webhook, no trigger, no deployment.
- The security scan confirms no secret, EIN, raw phone number, or non-synthetic contact detail is committed; only synthetic `.test` addresses and `555-01xx` numbers are used.
- Health output contains no secret, SID, EIN or phone number (asserted).

---

## 5. Deviations from the approved design

1. **Kill-switch default.** Implemented `SMS_KILL_SWITCH` default **ON** per the Step 1 authorization's mandatory safeguard ("The independent kill switch must default to ON"). The plan §9.1 lists the flag's values as `false`/`true` without stating an absent default; the authorization governs.
2. **`TriggerInstaller.gs` not modified.** The trigger installer needed no edit: `schedulerConfiguration_` continues to call `buildNotificationSettings_`, which `Settings.gs` now makes SMS-aware via `smsEnabledModeConflicts_`. This matches the plan's file list, which omits `TriggerInstaller.gs`.
3. **`eslint.config.mjs` updated** to declare the new SMS globals (the same treatment INC-07 gave its email module); not explicitly listed in §14.5 but required by the project's exhaustive `no-undef` global inventory.
4. **`config/*.script-properties.json.example` unchanged.** The committed DEV/PROD inventories already carry `SMS_ENABLED=false`; with `SMS_SEND_MODE` absent, SMS is `DISABLED` and the kill switch defaults ON. No example edit was required, and no actual DEV/PROD runtime setting was touched.

---

## 6. Safeguards checklist

- SMS remains `DISABLED` by default. ✓
- Independent kill switch defaults ON. ✓
- Missing, contradictory or unsafe configuration fails closed. ✓
- No automatic enabling through configuration defaults or migration. ✓
- Configuration checks produce no network requests or writes. ✓
- `DISABLED` behavior is identical to the accepted baseline. ✓
- Inbound polling configuration does not imply that polling proves consent (the pure validator only bounds the sync settings; no polling exists). ✓
- No `UrlFetchApp`/provider call, no Twilio credentials, no `SmsAdapter`/`SmsDispatcher`, no SMS transmission, no consent mutation, no manifest scope change, no schema migration, no webhook/trigger/deployment, no production activation. ✓

---

## 7. Merge record

- Branch head merged: `e1cb218` (PR #5, targeting `main`).
- **Merged** into `main` on 2026-11-23 with a merge commit (no squash, no rebase): `3e49476`.
- Post-merge `npm run check` on `3e49476` passes: Node 535/535, Python 15/15; the 300-decision, 3/3 aggregate run-row and 194/194 balance oracles are unchanged; data validation and security scan PASS.
- Step 1 report closed. No deployment, no SMS or Twilio activation, no trigger, and no INC-08 Step 2 work was performed.
