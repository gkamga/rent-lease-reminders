# PRE-01 Data Mapping — Control Record

**Status:** intake method replaced 2026-12-03 · **Production:** **NO-GO**
**Supersedes:** the earlier redacted-source-sample collection approach
**Source of record:** `docs/ONBOARDING-DATA-MAPPING.md`

PRE-01 no longer asks the owner to expose a redacted copy of an existing workbook. The landlord-facing `Rental_Information_Template_v4.xlsx` (template Version 4) is now the onboarding input. It is completed privately and returned to the owner/manager; the completed file and its mapping worksheet are kept outside this repository.

This control record authorizes no migration, production workbook change, deployment, trigger, provider call or delivery.

## 1. Method

| Item | Decision |
|---|---|
| Intake artifact | `Rental_Information_Template_v4.xlsx` — `Start Here`, `Tenants & Rent`, `Vacant Rentals`, `Unpaid Rent` |
| Mapping | `docs/ONBOARDING-DATA-MAPPING.md` — field-by-field mapping, deterministic transformations, validation gates, gaps and template corrections |
| Destination | canonical schema 1.3, imported only through the existing preview/import path in a disposable workbook |
| Accounting history | Start fresh by default; preserve verified outstanding rent, verified already-assessed unpaid fees, and consent/restriction/submission evidence needed for safe operation |
| Personal data | The completed template is private owner data. It is never committed, pasted into a prompt, or stored in this repository |

## 2. What the owner supplies

The completed template plus:

1. Management identity, production Google account, reply-to address and approved IANA time zone.
2. Every current rental agreement with signed dates, Total Rent, Tenant Rent (including `0` for a fully subsidized tenant), due day and authorized late-fee amount.
3. Property/unit identity for every address, including vacant units and multi-unit buildings.
4. Every verified unpaid month, its as-of date and any fee evidence.
5. Email permission status and SMS permission status/record reference, including opt-outs.
6. Pauses, dispute holds and any other restriction not represented in the template.
7. Whether prior reminder submission history exists and can be supplied as evidence.
8. The Tier B decision (start fresh is recommended) and the cutover/rollback plan.

## 3. Open decisions

The gaps and owner decisions are listed in `docs/ONBOARDING-DATA-MAPPING.md` §7 (G1–G13). The necessary template corrections are listed in §8. No schema change, new importer or template edit is authorized by this record.

## 4. Exit criteria

PRE-01 is complete only when:

1. The completed template and a signed mapping worksheet exist outside the repository.
2. Every template column is mapped or explicitly excluded and every gap is decided.
3. Every Tier A row passes the validation gates in a disposable workbook.
4. Verified outstanding rent and pre-existing unpaid fees reconcile to the owner's records.
5. The owner signs off on identity, money, consent, cutover and rollback.
6. No production workbook, deployment, trigger, provider or delivery state was changed.

## 5. Out of scope

- Importing real data into a production workbook.
- Changing the canonical schema, protected fixtures, manifest or dependencies.
- Inferring consent, a fee policy, a lease end date, a missing amount or an identity.
- Activating delivery, installing a trigger or deploying.
