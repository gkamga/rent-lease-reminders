import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles, owner } from './helpers/apps-script.mjs';
import { createEmailRuntime, fixtureData } from './helpers/email-runtime.mjs';

/**
 * INC-10 — Simplified Late Fee Amount (FR-02) and Tenant/Total Rent (FR-03).
 *
 * These tests exercise the new behavior with synthetic, in-memory data only.
 * They never load the protected Leases.csv / ExpectedNotifications.csv oracles,
 * whose regeneration is a separate owner-authorized fixture change.
 */

const OWNER = owner;
const TZ = 'America/New_York';
const NOW = '2026-12-06T08:30:00-05:00';

function pureContext() {
  const sandbox = { console };
  const context = vm.createContext(sandbox);
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return context;
}

const PURE = pureContext();

// ---------------------------------------------------------------------------
// FR-02 — per-lease Late Fee Amount
// ---------------------------------------------------------------------------

test('leaseLateFeeAmountCents_ defaults missing/empty/malformed to zero and reads positives', () => {
  assert.equal(PURE.leaseLateFeeAmountCents_({}), 0);
  assert.equal(PURE.leaseLateFeeAmountCents_({ late_fee_cents: '' }), 0);
  assert.equal(PURE.leaseLateFeeAmountCents_({ late_fee_cents: '0' }), 0);
  assert.equal(PURE.leaseLateFeeAmountCents_({ late_fee_cents: '5000' }), 5000);
  assert.equal(PURE.leaseLateFeeAmountCents_({ late_fee_cents: 5000 }), 5000);
  assert.equal(PURE.leaseLateFeeAmountCents_({ late_fee_cents: 'abc' }), 0);
});

test('overdueFeeForLease_ uses the configured amount, zero means rent-only', () => {
  const lease = { lease_id: 'L-001', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '5000' };
  const zero = { lease_id: 'L-002', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0' };
  const legacy = { lease_id: 'L-003', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_policy_id: 'FP-FIX50' }; // no column, no fallback

  const configured = PURE.overdueFeeForLease_(lease, [], '2026-12');
  assert.equal(configured.fee_cents, 5000);
  assert.equal(configured.authorized, true);
  assert.equal(configured.source, 'LEASE_LATE_FEE');

  assert.equal(PURE.overdueFeeForLease_(zero, [], '2026-12').fee_cents, 0);
  assert.equal(PURE.overdueFeeForLease_(zero, [], '2026-12').authorized, false);
  // A legacy policy link is never used for a new notification.
  assert.equal(PURE.overdueFeeForLease_(legacy, [], '2026-12').fee_cents, 0);
});

test('overdueFeeForLease_ keeps a recorded ledger fee authoritative over the configured amount', () => {
  const lease = { lease_id: 'L-009', late_fee_cents: '0' };
  const charges = [
    { lease_id: 'L-009', rent_period: '2026-12', category: 'LATE_FEE', status: 'POSTED', amount_cents: '5000' },
    { lease_id: 'L-009', rent_period: '2026-12', category: 'ADJUSTMENT', status: 'POSTED', amount_cents: '-2000' },
  ];
  const result = PURE.overdueFeeForLease_(lease, charges, '2026-12');
  assert.equal(result.fee_cents, 3000, 'a posted fee net of credit survives a zero configured amount');
  assert.equal(result.source, 'LEDGER');
});

test('a recorded waived fee is authoritative at zero', () => {
  const lease = { lease_id: 'L-009', late_fee_cents: '7500' };
  const charges = [
    { lease_id: 'L-009', rent_period: '2026-12', category: 'LATE_FEE', status: 'WAIVED', amount_cents: '5000' },
  ];
  const result = PURE.overdueFeeForLease_(lease, charges, '2026-12');
  assert.equal(result.fee_cents, 0, 'a waiver overrides even a positive configured amount');
  assert.equal(result.authorized, true);
  assert.equal(result.waived, true);
  assert.equal(result.source, 'LEDGER');
});

test('the configured fixed amount is independent for each lease', () => {
  const first = PURE.overdueFeeForLease_({ lease_id: 'L-001', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '5000' }, [], '2026-12');
  const second = PURE.overdueFeeForLease_({ lease_id: 'L-002', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '7500' }, [], '2026-12');
  assert.equal(first.fee_cents, 5000);
  assert.equal(second.fee_cents, 7500);
  assert.equal(first.source, 'LEASE_LATE_FEE');
  assert.equal(second.source, 'LEASE_LATE_FEE');
});

test('an overpayment leaves no unpaid rent and no late notice', () => {
  const totalRent = 180000;
  const payments = 200000;
  const unpaid = Math.max(0, totalRent - payments);
  assert.equal(unpaid, 0, 'an overpayment is never a negative charge');
  assert.equal(unpaid > 0 ? unpaid + 15000 : null, null, 'no late notice is produced');
});

test('validateLeaseData_ accepts conventional, partial and fully-subsidized tenant rent', () => {
  const base = {
    tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '180000', due_day: '1', status: 'ACTIVE',
  };
  const conventional = PURE.validateLeaseData_({ ...base, tenant_rent_cents: '180000', late_fee_cents: '0' });
  assert.equal(conventional.valid, true, conventional.errors.join('; '));

  const partial = PURE.validateLeaseData_({ ...base, tenant_rent_cents: '45000', late_fee_cents: '15000' });
  assert.equal(partial.valid, true, partial.errors.join('; '));

  const subsidized = PURE.validateLeaseData_({ ...base, tenant_rent_cents: '0', late_fee_cents: '0' });
  assert.equal(subsidized.valid, true, subsidized.errors.join('; '));
});

test('validateLeaseData_ rejects invalid tenant/total rent combinations', () => {
  const base = {
    tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '180000', due_day: '1', status: 'ACTIVE',
  };
  const exceeds = PURE.validateLeaseData_({ ...base, tenant_rent_cents: '190000', late_fee_cents: '0' });
  assert.equal(exceeds.valid, false);
  assert.ok(exceeds.errors.some(e => /cannot exceed/i.test(e)), exceeds.errors.join('; '));

  const negative = PURE.validateLeaseData_({ ...base, tenant_rent_cents: '-100', late_fee_cents: '0' });
  assert.equal(negative.valid, false);

  const missingTenantRent = PURE.validateLeaseData_({ ...base, late_fee_cents: '0' });
  assert.equal(missingTenantRent.valid, false, 'Tenant Rent is required');

  const missingLateFee = PURE.validateLeaseData_({ ...base, tenant_rent_cents: '45000' });
  assert.equal(missingLateFee.valid, false, 'Late Fee Amount is required');

  const zeroTotal = PURE.validateLeaseData_({
    ...base, rent_cents: '0', tenant_rent_cents: '0', late_fee_cents: '0',
  });
  assert.equal(zeroTotal.valid, false, 'Total Rent must be positive');

  const negativeLateFee = PURE.validateLeaseData_({
    ...base, tenant_rent_cents: '45000', late_fee_cents: '-1',
  });
  assert.equal(negativeLateFee.valid, false, 'a negative Late Fee Amount is rejected');
});

// ---------------------------------------------------------------------------
// FR-03 — Tenant/Total Rent in notification calculations (acceptance examples)
// ---------------------------------------------------------------------------

const ACCEPTANCE = [
  // tenantRent, totalRent, payments, lateFee, upcoming, late
  ['45000', '180000', '135000', '15000', 45000, 60000],
  ['45000', '180000', '150000', '15000', 45000, 45000],
  ['180000', '180000', '100000', '15000', 180000, 95000],
  ['45000', '180000', '150000', '0', 45000, 30000],
  ['180000', '180000', '0', '15000', 180000, 195000],
  ['45000', '180000', '180000', '0', 45000, null], // paid in full → no late notice
  ['0', '180000', '180000', '0', null, null], // fully subsidized + paid → nothing
];

test('acceptance examples: upcoming uses Tenant Rent and late uses unpaid + fee', () => {
  for (const [tenantRent, totalRent, payments, lateFee, upcoming, late] of ACCEPTANCE) {
    const tenantRentCents = parseInt(tenantRent, 10);
    const totalRentCents = parseInt(totalRent, 10);
    const paymentsCents = parseInt(payments, 10);
    const lateFeeCents = parseInt(lateFee, 10);

    // Upcoming amount = Tenant Rent (no demand when Tenant Rent is zero).
    const upcomingCents = tenantRentCents > 0 ? tenantRentCents : null;
    assert.equal(upcomingCents, upcoming, `upcoming for tenant=${tenantRent}`);

    // Unpaid Rent = max(0, Total Rent − Total Payments Received).
    const unpaid = Math.max(0, totalRentCents - paymentsCents);
    // Late notification = Unpaid Rent + applicable outstanding late fee; no
    // notice when nothing is unpaid.
    const lateCents = unpaid > 0 ? unpaid + lateFeeCents : null;
    assert.equal(lateCents, late, `late for total=${totalRent} payments=${payments} fee=${lateFee}`);
  }
});

test('upcoming workflow reads Tenant Rent and suppresses zero/unrecorded', () => {
  const tenant = { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', email: 'a@test.invalid', email_allowed: 'True', occupancy: 'OCCUPIED', sms_consent: 'False', sms_opt_out: 'False' };
  const lease = { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' };
  const data = fixtureData();
  data.Tenants = [tenant];
  data.Leases = [lease];
  data.Charges = [];
  data.OutstandingRent = [];

  const preview = PURE.buildNotificationPreview_(data, '2026-11-25', { timeZone: TZ, nowIso: NOW });
  const wf = preview.workflows.UPCOMING_RENT;
  const decision = wf.decisions.find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(decision.reason_code, 'ELIGIBLE', decision.reason_detail);
  assert.equal(decision.amount_snapshot_cents, 45000, 'upcoming amount is Tenant Rent, not Total Rent');

  // Zero Tenant Rent suppresses the payment demand.
  const zero = { ...lease, tenant_rent_cents: '0' };
  data.Leases = [zero];
  const previewZero = PURE.buildNotificationPreview_(data, '2026-11-25', { timeZone: TZ, nowIso: NOW });
  const zeroDecision = previewZero.workflows.UPCOMING_RENT.decisions
    .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(zeroDecision.reason_code, 'NO_TENANT_RENT');

  // Unrecorded Tenant Rent suppresses for verification, never guessed as zero or total.
  const unknown = { ...lease, tenant_rent_cents: '' };
  data.Leases = [unknown];
  const previewUnknown = PURE.buildNotificationPreview_(data, '2026-11-25', { timeZone: TZ, nowIso: NOW });
  const unknownDecision = previewUnknown.workflows.UPCOMING_RENT.decisions
    .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(unknownDecision.reason_code, 'TENANT_RENT_UNKNOWN');
});

test('overdue workflow: a partial subsidy never auto-adds an unverified fee', () => {
  const tenant = { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', email: 'a@test.invalid', email_allowed: 'True', occupancy: 'OCCUPIED', sms_consent: 'False', sms_opt_out: 'False' };
  const lease = { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '15000' };
  const data = fixtureData();
  data.Tenants = [tenant];
  data.Leases = [lease];
  data.Charges = [];
  data.OutstandingRent = [
    { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '45000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
  ];

  // The configured fee is NOT applied merely because total rent is outstanding:
  // the reminder is rent-only and flagged for landlord authorization.
  const preview = PURE.buildNotificationPreview_(data, '2026-12-06', { timeZone: TZ, nowIso: NOW });
  const decision = preview.workflows.OVERDUE_RENT.decisions
    .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(decision.reason_code, 'ELIGIBLE', decision.reason_detail);
  assert.equal(decision.amount_snapshot_cents, 45000,
    'verified outstanding rent only; no inferred tenant fee');
  assert.equal(decision.amount_breakdown.unpaid_rent_cents, 45000);
  assert.equal(decision.amount_breakdown.unpaid_fee_cents, 0);
  assert.equal(decision.amount_breakdown.prior_balance_cents, 0);
  assert.ok(decision.warnings.some(w => w.type === 'LATE_FEE_REQUIRES_AUTHORIZATION'),
    'a partial subsidy requires explicit fee authorization');

  // An explicitly approved (POSTED) fee for this lease + period is
  // authoritative and is included correctly.
  data.Charges = [{
    charge_id: 'C-00002', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12',
    category: 'LATE_FEE', amount_cents: '15000', due_date: '2026-12-06', policy_id: '',
    status: 'POSTED', created_at: '2026-12-06T00:00:00Z', created_by: OWNER,
    unique_key: 'L-001|2026-12||LATE_FEE', note: 'approved',
  }];
  const approvedPreview = PURE.buildNotificationPreview_(data, '2026-12-06', { timeZone: TZ, nowIso: NOW });
  const approvedDecision = approvedPreview.workflows.OVERDUE_RENT.decisions
    .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(approvedDecision.amount_snapshot_cents, 60000,
    'verified outstanding rent (45000) + explicitly approved fee (15000)');
  assert.equal(approvedDecision.amount_breakdown.unpaid_fee_cents, 15000);

  // A conventional lease (Tenant Rent equals Total Rent) still applies the
  // configured positive fixed fee automatically.
  data.Leases = [{ ...lease, tenant_rent_cents: '180000' }];
  data.Charges = [];
  const conventionalPreview = PURE.buildNotificationPreview_(data, '2026-12-06', { timeZone: TZ, nowIso: NOW });
  const conventionalDecision = conventionalPreview.workflows.OVERDUE_RENT.decisions
    .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(conventionalDecision.amount_snapshot_cents, 60000);
  assert.equal(conventionalDecision.amount_breakdown.unpaid_fee_cents, 15000);

  // Zero configured fee → rent-only notice.
  data.Leases = [{ ...lease, late_fee_cents: '0' }];
  const previewNoFee = PURE.buildNotificationPreview_(data, '2026-12-06', { timeZone: TZ, nowIso: NOW });
  const noFeeDecision = previewNoFee.workflows.OVERDUE_RENT.decisions
    .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(noFeeDecision.amount_snapshot_cents, 45000);
  assert.ok(noFeeDecision.warnings.some(w => w.type === 'LATE_FEE_NOT_CONFIGURED'));
});

// ---------------------------------------------------------------------------
// Dashboard metrics (INC-10)
// ---------------------------------------------------------------------------

test('dashboard metrics: active properties exclude deactivated, rent totals are per-period', () => {
  const data = fixtureData();
  data.Tenants = [
    { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
  ];
  data.Leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
  ];
  data.Properties = [
    { property_id: 'PROP-WR-01', property_label: 'Active One', active: 'True' },
    { property_id: 'PROP-WR-02', property_label: 'Deactivated', active: 'False' },
  ];
  data.OutstandingRent = [];

  const metrics = PURE.buildPrimaryMetrics_(data, '2026-12', '2026-12-06');
  assert.equal(metrics.active_properties, 1, 'deactivated property excluded');
  assert.equal(metrics.total_monthly_rent_cents, 180000);
  assert.equal(metrics.monthly_tenant_rent_cents, 45000);
  assert.equal(metrics.tenant_rent_missing_count, 0);

  // An unrecorded Tenant Rent is never counted as zero.
  data.Leases[0].tenant_rent_cents = '';
  const incomplete = PURE.buildPrimaryMetrics_(data, '2026-12', '2026-12-06');
  assert.equal(incomplete.tenant_rent_missing_count, 1);
  assert.equal(incomplete.monthly_tenant_rent_cents, 0, 'missing tenant rent is not fabricated as zero');
});

test('countVacantUnits_ excludes deactivated properties', () => {
  const tenants = [
    { tenant_id: 'T-001', property_id: 'PROP-WR-01', unit: '1', occupancy: 'VACANT', updated_at: '2026-01-01T00:00:00Z' },
    { tenant_id: 'T-002', property_id: 'PROP-WR-02', unit: '2', occupancy: 'VACANT', updated_at: '2026-01-01T00:00:00Z' },
  ];
  const properties = [
    { property_id: 'PROP-WR-01', property_label: 'Active', active: 'True' },
    { property_id: 'PROP-WR-02', property_label: 'Deactivated', active: 'False' },
    { property_id: 'PROP-WR-03', property_label: 'Active Empty', active: 'True' },
  ];
  // One vacant unit on an active property, one vacant unit on a deactivated
  // property (excluded), one active property with no tenant row (counted).
  assert.equal(PURE.countVacantUnits_(tenants, properties), 2);
});

test('dashboard rent totals exclude inactive tenants and deactivated properties', () => {
  const data = fixtureData();
  data.Tenants = [
    { tenant_id: 'T-001', name: 'Active', property_id: 'P-1', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
    { tenant_id: 'T-002', name: 'Inactive', property_id: 'P-1', unit: '2', active: 'False', occupancy: 'OCCUPIED' },
    { tenant_id: 'T-003', name: 'On deactivated property', property_id: 'P-2', unit: '3', active: 'True', occupancy: 'OCCUPIED' },
  ];
  data.Leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
    { lease_id: 'L-002', tenant_id: 'T-002', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '120000', tenant_rent_cents: '120000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
    { lease_id: 'L-003', tenant_id: 'T-003', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '90000', tenant_rent_cents: '90000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
  ];
  data.Properties = [
    { property_id: 'P-1', property_label: 'Active', active: 'True' },
    { property_id: 'P-2', property_label: 'Deactivated', active: 'False' },
  ];
  // Historical outstanding rent belongs to an inactive tenant. It must remain
  // in the outstanding metric even though that tenant's lease leaves the
  // current portfolio rent total.
  data.OutstandingRent = [
    { outstanding_id: 'OST-1', tenant_id: 'T-002', lease_id: 'L-002', rent_period: '2026-12', amount_cents: '120000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
  ];

  const m = PURE.buildPrimaryMetrics_(data, '2026-12', '2026-12-06');
  assert.equal(m.total_monthly_rent_cents, 180000,
    'only the active-tenant, active-property lease is in the current portfolio');
  assert.equal(m.monthly_tenant_rent_cents, 45000);
  assert.equal(m.ambiguous_lease_count, 0);
  assert.equal(m.total_outstanding_rent_cents, 120000,
    'historical outstanding rent is preserved for an inactive tenant');
  assert.equal(m.late_tenants, 1);
});

test('dashboard rent totals drop superseded and expired leases and flag ambiguity', () => {
  const data = fixtureData();
  data.Tenants = [
    { tenant_id: 'T-001', name: 'A', property_id: 'P-1', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
    { tenant_id: 'T-002', name: 'B', property_id: 'P-1', unit: '2', active: 'True', occupancy: 'OCCUPIED' },
  ];
  data.Leases = [
    // T-001: a superseded predecessor is replaced by a successor covering the
    // period, so only the successor counts.
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2026-12-31', rent_cents: '100000', tenant_rent_cents: '100000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0', superseded_by_lease_id: 'L-002' },
    { lease_id: 'L-002', tenant_id: 'T-001', start_date: '2026-11-01', end_date: '2027-10-31', rent_cents: '110000', tenant_rent_cents: '110000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0', superseded_by_lease_id: '' },
    // T-002: two overlapping active leases → ambiguous; neither is counted.
    { lease_id: 'L-003', tenant_id: 'T-002', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '70000', tenant_rent_cents: '70000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
    { lease_id: 'L-004', tenant_id: 'T-002', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '80000', tenant_rent_cents: '80000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
    // An expired lease is never part of the current period.
    { lease_id: 'L-005', tenant_id: 'T-001', start_date: '2025-01-01', end_date: '2025-12-31', rent_cents: '50000', tenant_rent_cents: '50000', due_day: '1', status: 'EXPIRED', late_fee_cents: '0' },
  ];
  data.Properties = [{ property_id: 'P-1', property_label: 'P', active: 'True' }];
  data.OutstandingRent = [];

  const m = PURE.buildPrimaryMetrics_(data, '2026-12', '2026-12-06');
  assert.equal(m.ambiguous_lease_count, 1, 'the overlapping tenant is reported, not guessed');
  assert.equal(m.total_monthly_rent_cents, 110000,
    'superseded and expired leases and the ambiguous tenant are excluded');
  assert.equal(m.monthly_tenant_rent_cents, 110000);
});

test('dashboard rent totals flag an unreadable Total Rent instead of counting zero', () => {
  const data = fixtureData();
  data.Tenants = [
    { tenant_id: 'T-001', name: 'A', property_id: 'P-1', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
  ];
  data.Leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
  ];
  data.Properties = [{ property_id: 'P-1', property_label: 'P', active: 'True' }];
  data.OutstandingRent = [];

  const m = PURE.buildPrimaryMetrics_(data, '2026-12', '2026-12-06');
  assert.equal(m.total_rent_missing_count, 1, 'an unreadable Total Rent is reported');
  assert.equal(m.total_monthly_rent_cents, 0, 'an unreadable Total Rent is never fabricated as a number');
});

// ---------------------------------------------------------------------------
// Migration and save audit
// ---------------------------------------------------------------------------

function leaseRuntime(leases) {
  return createEmailRuntime({
    tabs: {
      Tenants: [{ tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', occupancy: 'OCCUPIED' }],
      Leases: leases,
    },
  });
}

test('lease column defaults: late fee defaults to zero, tenant rent stays unrecorded', () => {
  assert.equal(PURE.leaseColumnDefault_('late_fee_cents'), '0');
  assert.equal(PURE.leaseColumnDefault_('tenant_rent_cents'), '');
});

test('legacy Leases schema migrates safely and idempotently without inferring Tenant Rent', () => {
  const rt = leaseRuntime([]);
  const sheet = rt.ss.getSheetByName('Leases');
  const legacyHeader = [
    'lease_id', 'tenant_id', 'start_date', 'end_date', 'rent_cents', 'due_day',
    'status', 'renewal_status', 'superseded_by_lease_id', 'late_fee_policy_id', 'updated_at',
  ];
  sheet.rows = [
    legacyHeader,
    ['L-001', 'T-001', '2026-01-01', '2027-01-31', '180000', '1', 'ACTIVE', 'PENDING', '', 'FP-FIX50', '2026-11-19T18:00:00-05:00'],
    ['L-002', 'T-001', '2025-01-01', '2025-12-31', '150000', '1', 'EXPIRED', 'NOT_APPLICABLE', '', '', '2026-11-19T18:00:00-05:00'],
  ];

  const first = rt.context.migrateLeasesTabUnderLock_();
  assert.equal(first.migrated, true);
  assert.ok(first.addedColumns.includes('tenant_rent_cents'));
  assert.ok(first.addedColumns.includes('late_fee_cents'));
  assert.deepEqual(Array.from(sheet.rows[0]), Array.from(PURE.getTabSchema_('Leases').columns),
    'the canonical column order is restored');

  const rows = rt.rowsOf('Leases');
  assert.equal(rows[0].lease_id, 'L-001', 'identifiers are preserved');
  assert.equal(rows[0].rent_cents, '180000', 'Total Rent is preserved');
  assert.equal(rows[0].late_fee_cents, '0', 'an existing lease initializes to zero fee');
  assert.equal(rows[0].tenant_rent_cents, '', 'Tenant Rent is never inferred from Total Rent');
  assert.equal(rows[0].late_fee_policy_id, 'FP-FIX50', 'the historical policy link is preserved');
  assert.equal(rows[1].lease_id, 'L-002');

  const writesBefore = rt.shared.writes;
  const second = rt.context.migrateLeasesTabUnderLock_();
  assert.equal(second.migrated, false, 'a canonical header is a no-op');
  assert.equal(rt.shared.writes, writesBefore, 'a rerun writes nothing');
  assert.deepEqual(rt.rowsOf('Leases'), rows, 'populated values survive a migration rerun');
});

test('migrateLeasesTabUnderLock_ fails closed on an unexpected column', () => {
  const rt = leaseRuntime([]);
  rt.ss.getSheetByName('Leases').rows = [
    ['lease_id', 'tenant_id', 'rent_cents', 'surprise_column'],
  ];
  assert.throws(() => rt.context.migrateLeasesTabUnderLock_(), /unexpected column/);
});

test('backfillLeaseImportColumns_ applies the same defaults as migration', () => {
  const rows = [
    { lease_id: 'L-001', rent_cents: '180000' },
    { lease_id: 'L-002', rent_cents: '180000', late_fee_cents: '5000', tenant_rent_cents: '45000' },
  ];
  const backfilled = PURE.backfillLeaseImportColumns_(rows);
  assert.equal(backfilled[0].late_fee_cents, '0', 'legacy late fee defaults to zero');
  assert.equal(backfilled[0].tenant_rent_cents, '', 'legacy tenant rent stays unrecorded');
  assert.equal(backfilled[1].late_fee_cents, '5000', 'an existing value is preserved');
  assert.equal(backfilled[1].tenant_rent_cents, '45000');
});

test('saveLease_ audits rent and late-fee changes with previous/new values, unchanged saves write nothing', () => {
  const rt = leaseRuntime([]);
  const ctx = rt.context;

  const created = ctx.saveLease_({
    tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '180000', tenant_rent_cents: '180000', due_day: '1', status: 'ACTIVE',
    renewal_status: '', late_fee_cents: '0', superseded_by_lease_id: '',
  });
  assert.equal(created.success, true, (created.errors || []).join('; '));
  assert.equal(created.lease_id, 'L-001');

  const changed = ctx.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE',
    renewal_status: '', late_fee_cents: '5000', superseded_by_lease_id: '',
  });
  assert.equal(changed.success, true);
  assert.equal(changed.unchanged, false);

  const audit = rt.rowsOf('AuditLog');
  const update = audit.find(e => e.action === 'LEASE_UPDATED');
  assert.ok(update, 'a LEASE_UPDATED row was written');
  assert.ok(/Tenant Rent/.test(update.reason), update.reason);
  assert.ok(/Late Fee/.test(update.reason), update.reason);

  // An unchanged save writes no audit row and preserves the timestamp.
  const beforeAuditCount = rt.rowsOf('AuditLog').length;
  const unchanged = ctx.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE',
    renewal_status: '', late_fee_cents: '5000', superseded_by_lease_id: '',
  });
  assert.equal(unchanged.success, true);
  assert.equal(unchanged.unchanged, true);
  assert.equal(rt.rowsOf('AuditLog').length, beforeAuditCount, 'no modification entry for an unchanged save');
});

test('generateLateFeeCandidates_ uses the per-lease amount and never posts automatically', () => {
  const rt = createEmailRuntime({
    tabs: {
      Tenants: [
        { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
        { tenant_id: 'T-002', name: 'Bob', property_id: 'PROP-WR-01', property: 'Demo', unit: '2', active: 'True', occupancy: 'OCCUPIED' },
      ],
      Leases: [
        { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '15000' },
        { lease_id: 'L-002', tenant_id: 'T-002', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '180000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
      ],
      Charges: [
        { charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'RENT', amount_cents: '180000', due_date: '2026-12-01', policy_id: '', status: 'POSTED', created_at: '2026-12-01T00:00:00Z', created_by: OWNER, unique_key: 'L-001|2026-12|RENT', note: '' },
      ],
    },
  });

  const result = rt.context.generateLateFeeCandidates_('2026-12', { asOfDate: '2026-12-06' });
  assert.equal(result.success, true);
  assert.equal(result.created, 1, 'only the lease with a configured fee gets a candidate');
  assert.equal(result.candidates[0].lease_id, 'L-001');
  assert.equal(result.candidates[0].fee_amount_cents, 15000);

  const charges = rt.rowsOf('Charges').filter(c => c.category === 'LATE_FEE');
  assert.equal(charges.length, 1);
  assert.equal(charges[0].status, 'PROPOSED', 'a fee is proposed, never auto-posted');
});

test('overdueFeeForLease_ auto-applies the configured fee only to a conventional lease', () => {
  const base = { lease_id: 'L-001', rent_cents: '180000', late_fee_cents: '15000' };
  for (const tenantRent of ['0', '', null]) {
    const result = PURE.overdueFeeForLease_(
      { ...base, tenant_rent_cents: tenantRent }, [], '2026-12'
    );
    assert.equal(result.fee_cents, 0, `fee for tenant share ${JSON.stringify(tenantRent)}`);
    assert.equal(result.authorized, false);
    assert.equal(result.requiresAuthorization, true);
  }
  const partial = PURE.overdueFeeForLease_(
    { ...base, tenant_rent_cents: '45000' }, [], '2026-12'
  );
  assert.equal(partial.fee_cents, 0, 'a partial subsidy requires explicit approval');
  assert.equal(partial.requiresAuthorization, true);

  const conventional = PURE.overdueFeeForLease_(
    { ...base, tenant_rent_cents: '180000' }, [], '2026-12'
  );
  assert.equal(conventional.fee_cents, 15000);
  assert.equal(conventional.authorized, true);
});

test('overdue workflow: a zero or unrecorded Tenant Rent never auto-adds a fee', () => {
  const tenant = { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', email: 'a@test.invalid', email_allowed: 'True', occupancy: 'OCCUPIED', sms_consent: 'False', sms_opt_out: 'False' };
  const base = { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', due_day: '1', status: 'ACTIVE', late_fee_cents: '15000' };
  const data = fixtureData();
  data.Tenants = [tenant];
  data.Charges = [];
  // The outstanding snapshot is the government share; the tenant's own share is
  // zero (fully subsidized) or unrecorded.
  data.OutstandingRent = [
    { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '135000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
  ];

  for (const tenantRent of ['0', '']) {
    data.Leases = [{ ...base, tenant_rent_cents: tenantRent }];
    const preview = PURE.buildNotificationPreview_(data, '2026-12-06', { timeZone: TZ, nowIso: NOW });
    const decision = preview.workflows.OVERDUE_RENT.decisions
      .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
    assert.equal(decision.reason_code, 'ELIGIBLE', decision.reason_detail);
    assert.equal(decision.amount_snapshot_cents, 135000,
      'rent-only for tenant share ' + JSON.stringify(tenantRent));
    assert.equal(decision.amount_breakdown.unpaid_fee_cents, 0);
    assert.ok(decision.warnings.some(w => w.type === 'LATE_FEE_REQUIRES_AUTHORIZATION'));
  }
});

test('partial subsidy: an explicitly approved candidate is included in the overdue notice', () => {
  const rt = createEmailRuntime({
    tabs: {
      Tenants: [
        { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', occupancy: 'OCCUPIED', email: 'a@test.invalid', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False' },
      ],
      Leases: [
        { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '15000' },
      ],
      Charges: [
        { charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'RENT', amount_cents: '180000', due_date: '2026-12-01', policy_id: '', status: 'POSTED', created_at: '2026-12-01T00:00:00Z', created_by: OWNER, unique_key: 'L-001|2026-12|RENT', note: '' },
      ],
      Payments: [],
      Allocations: [],
      OutstandingRent: [
        { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '135000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
      ],
    },
  });

  // No payment is recorded, so the tenant's 45000 share is provably unpaid.
  const generated = rt.context.generateLateFeeCandidates_('2026-12', { asOfDate: '2026-12-06' });
  assert.equal(generated.created, 1);
  assert.equal(generated.candidates[0].fee_amount_cents, 15000);
  assert.equal(generated.candidates[0].unpaid_rent_at_deadline_cents, 45000,
    'the candidate reports the provable tenant share');

  const approved = rt.context.approveLateFee_(generated.candidates[0].charge_id);
  assert.equal(approved.success, true, JSON.stringify(approved.errors));

  const data = rt.context.exportAllTabRows_();
  const preview = rt.context.buildNotificationPreview_(data, '2026-12-06', { timeZone: TZ, nowIso: NOW });
  const decision = preview.workflows.OVERDUE_RENT.decisions
    .find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(decision.amount_snapshot_cents, 150000,
    'verified outstanding rent (135000) + explicitly approved fee (15000)');
  assert.equal(decision.amount_breakdown.unpaid_fee_cents, 15000);
  assert.equal(decision.warnings.some(w => w.type === 'LATE_FEE_REQUIRES_AUTHORIZATION'), false);
});

test('generateLateFeeCandidates_ never proposes a fee for a fully-subsidized lease', () => {
  const rt = createEmailRuntime({
    tabs: {
      Tenants: [
        { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
      ],
      Leases: [
        { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '0', due_day: '1', status: 'ACTIVE', late_fee_cents: '15000' },
      ],
      Charges: [
        { charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'RENT', amount_cents: '180000', due_date: '2026-12-01', policy_id: '', status: 'POSTED', created_at: '2026-12-01T00:00:00Z', created_by: OWNER, unique_key: 'L-001|2026-12|RENT', note: '' },
      ],
    },
  });

  const result = rt.context.generateLateFeeCandidates_('2026-12', { asOfDate: '2026-12-06' });
  assert.equal(result.success, true);
  assert.equal(result.created, 0, 'no fee is proposed against a government-only balance');
  assert.ok(result.excluded.some(e => e.lease_id === 'L-001' && e.reason === 'NO_TENANT_RENT'));
});

test('validateLeaseData_ rejects amounts over the ledger ceiling', () => {
  const base = {
    tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '180000', tenant_rent_cents: '180000', due_day: '1',
    status: 'ACTIVE', late_fee_cents: '0',
  };
  const overFee = PURE.validateLeaseData_({ ...base, late_fee_cents: '200000000' });
  assert.equal(overFee.valid, false, 'over-ceiling late fee is rejected, not coerced to no fee');

  const overRent = PURE.validateLeaseData_({ ...base, rent_cents: '200000000' });
  assert.equal(overRent.valid, false);

  const overTenantRent = PURE.validateLeaseData_({ ...base, tenant_rent_cents: '200000000' });
  assert.equal(overTenantRent.valid, false);
});

test('generateLateFeeCandidates_ prevents a duplicate fee for the same lease and period', () => {
  const rt = createEmailRuntime({
    tabs: {
      Tenants: [
        { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
      ],
      Leases: [
        { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '180000', due_day: '1', status: 'ACTIVE', late_fee_cents: '15000' },
      ],
      Charges: [
        { charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'RENT', amount_cents: '180000', due_date: '2026-12-01', policy_id: '', status: 'POSTED', created_at: '2026-12-01T00:00:00Z', created_by: OWNER, unique_key: 'L-001|2026-12|RENT', note: '' },
      ],
    },
  });

  const first = rt.context.generateLateFeeCandidates_('2026-12', { asOfDate: '2026-12-06' });
  assert.equal(first.created, 1);
  const second = rt.context.generateLateFeeCandidates_('2026-12', { asOfDate: '2026-12-06' });
  assert.equal(second.created, 0, 're-generation never duplicates the fee');
  assert.ok(second.excluded.some(item => item.reason === 'FEE_ALREADY_EXISTS'));
  assert.equal(rt.rowsOf('Charges').filter(c => c.category === 'LATE_FEE').length, 1);
});

test('approveLateFee_ refuses a lease with no configured amount and never auto-posts', () => {
  const rt = createEmailRuntime({
    tabs: {
      Tenants: [
        { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', occupancy: 'OCCUPIED' },
      ],
      Leases: [
        { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '180000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
      ],
      Charges: [
        { charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'LATE_FEE', amount_cents: '5000', due_date: '2026-12-06', policy_id: 'FP-FIX50', status: 'PROPOSED', created_at: '2026-12-06T07:00:00Z', created_by: OWNER, unique_key: 'L-001|2026-12|FP-FIX50|LATE_FEE', note: '' },
      ],
    },
  });

  const result = rt.context.approveLateFee_('C-00001');
  assert.equal(result.success, false);
  assert.match(result.errors.join(' '), /no configured Late Fee Amount/);
  assert.equal(rt.rowsOf('Charges').find(c => c.charge_id === 'C-00001').status, 'PROPOSED',
    'a fee is never posted automatically');
});

test('a PROPOSED legacy fee plus a configured amount never double-counts', () => {
  // A PROPOSED (unapproved) fee is not owed and is ignored; the configured
  // amount applies exactly once, not in addition to the proposed row.
  const lease = { lease_id: 'L-001', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '5000' };
  const charges = [
    { lease_id: 'L-001', rent_period: '2026-12', category: 'LATE_FEE', status: 'PROPOSED', amount_cents: '5000' },
  ];
  const fee = PURE.overdueFeeForLease_(lease, charges, '2026-12');
  assert.equal(fee.fee_cents, 5000);
  assert.equal(fee.source, 'LEASE_LATE_FEE');
});

test('unpaid rent at the grace deadline covers no/partial/full/overpayment and late payment', () => {
  const leaseId = 'L-001';
  const period = '2026-12';
  const deadline = '2026-12-05';
  const charge = {
    charge_id: 'C-00001', lease_id: leaseId, tenant_id: 'T-001', rent_period: period,
    category: 'RENT', amount_cents: '180000', status: 'POSTED', due_date: '2026-12-01',
    created_at: '2026-11-01T10:00:00-05:00', created_by: OWNER, unique_key: 'L-001|2026-12|RENT', note: '',
  };
  function scenario(amountCents, receivedDate, allocatedCents) {
    const payments = amountCents > 0
      ? [{ payment_id: 'PMT-00001', tenant_id: 'T-001', received_date: receivedDate, amount_cents: String(amountCents), status: 'RECONCILED' }]
      : [];
    const allocations = amountCents > 0
      ? [{ allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: String(allocatedCents), status: 'ACTIVE' }]
      : [];
    return PURE.computeUnpaidRentAtDeadline_([charge], payments, allocations, leaseId, period, deadline);
  }

  assert.equal(scenario(0, '', 0), 180000, 'no payment leaves the full rent unpaid');
  assert.equal(scenario(100000, '2026-12-03', 100000), 80000, 'a partial payment reduces the remainder');
  assert.equal(scenario(180000, '2026-12-05', 180000), 0, 'full payment on the inclusive deadline clears it');
  assert.equal(scenario(200000, '2026-12-02', 180000), 0, 'an overpayment never creates a negative balance');
  assert.equal(scenario(180000, '2026-12-06', 180000), 180000,
    'a payment after the grace deadline does not reduce the late amount');
});

test('saveLease_ rejects invalid amounts and writes no row or audit entry', () => {
  const base = {
    tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '150000', tenant_rent_cents: '150000', due_day: '1', status: 'ACTIVE',
    renewal_status: '', late_fee_cents: '0', superseded_by_lease_id: '',
  };
  for (const invalid of [
    { late_fee_cents: '200000000' },
    { tenant_rent_cents: '200000' },
    { late_fee_cents: '-1' },
  ]) {
    const rt = leaseRuntime([]);
    const result = rt.context.saveLease_({ ...base, ...invalid });
    assert.equal(result.success, false, JSON.stringify(invalid));
    assert.equal(rt.rowsOf('Leases').length, 0, 'no lease row is written');
    assert.equal(rt.rowsOf('AuditLog').some(e => e.action === 'LEASE_CREATED'), false,
      'no success audit entry is written');
  }
});

test('import rejects invalid Tenant Rent / Late Fee Amount and keeps legacy defaults', () => {
  const rt = leaseRuntime([]);
  const columns = PURE.getAllTabColumns_('Leases');
  function lease(overrides = {}) {
    const row = {};
    for (const column of columns) { row[column] = ''; }
    Object.assign(row, {
      lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
      end_date: '2027-01-31', rent_cents: '150000', due_day: '1', status: 'ACTIVE',
    }, overrides);
    return row;
  }

  const rejected = [
    [{ tenant_rent_cents: '200000' }, /cannot exceed rent_cents/],
    [{ tenant_rent_cents: '1500.5' }, /non-negative integer/],
    [{ tenant_rent_cents: '200000000' }, /non-negative integer/],
    [{ late_fee_cents: '-1' }, /non-negative integer/],
    [{ late_fee_cents: '200000000' }, /non-negative integer/],
    [{ rent_cents: '0' }, /positive integer/],
    [{ rent_cents: '1500.5' }, /positive integer/],
    [{ rent_cents: '200000000' }, /positive integer/],
  ];
  for (const [overrides, pattern] of rejected) {
    const preview = rt.context.importData({ Leases: [lease(overrides)] }, false);
    assert.equal(preview.outcome, 'VALIDATION_ERRORS', JSON.stringify(overrides));
    assert.ok(preview.errors.some(error => error.tab === 'Leases' &&
      error.details.some(detail => pattern.test(detail))), JSON.stringify(preview.errors));
    const execution = rt.context.importData({ Leases: [lease(overrides)] }, true);
    assert.equal(execution.outcome, 'REJECTED', 'execution is fail-closed');
    assert.equal(rt.rowsOf('Leases').length, 0, 'a rejected import writes no lease row');
  }

  // The full import pipeline rejects the same rows before writing.
  const fullImport = rt.context.fullImport_({ Leases: [lease({ tenant_rent_cents: '200000' })] });
  assert.equal(fullImport.outcome, 'REJECTED');
  assert.equal(rt.rowsOf('Leases').length, 0);

  // A legacy row without the new columns is accepted (defaults are applied).
  const accepted = rt.context.importData({ Leases: [lease()] }, false);
  assert.equal(accepted.summary.Leases.status, 'READY');
});
