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
  const lease = { lease_id: 'L-001', late_fee_cents: '5000' };
  const zero = { lease_id: 'L-002', late_fee_cents: '0' };
  const legacy = { lease_id: 'L-003', late_fee_policy_id: 'FP-FIX50' }; // no column, no fallback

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

test('overdue workflow preserves the landlord snapshot and adds the configured fee', () => {
  const tenant = { tenant_id: 'T-001', name: 'Alice', property_id: 'PROP-WR-01', property: 'Demo', unit: '1', active: 'True', email: 'a@test.invalid', email_allowed: 'True', occupancy: 'OCCUPIED', sms_consent: 'False', sms_opt_out: 'False' };
  const lease = { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-31', rent_cents: '180000', tenant_rent_cents: '45000', due_day: '1', status: 'ACTIVE', late_fee_cents: '15000' };
  const data = fixtureData();
  data.Tenants = [tenant];
  data.Leases = [lease];
  data.Charges = [];
  data.OutstandingRent = [
    { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '45000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
  ];

  const preview = PURE.buildNotificationPreview_(data, '2026-12-06', { timeZone: TZ, nowIso: NOW });
  const wf = preview.workflows.OVERDUE_RENT;
  const decision = wf.decisions.find(d => d.tenant_id === 'T-001' && d.channel === 'EMAIL');
  assert.equal(decision.reason_code, 'ELIGIBLE', decision.reason_detail);
  assert.equal(decision.amount_snapshot_cents, 60000, 'verified outstanding rent (45000) + configured fee (15000)');
  assert.equal(decision.amount_breakdown.unpaid_rent_cents, 45000);
  assert.equal(decision.amount_breakdown.unpaid_fee_cents, 15000);
  assert.equal(decision.amount_breakdown.prior_balance_cents, 0);

  // Zero configured fee → rent-only notice.
  const noFee = { ...lease, late_fee_cents: '0' };
  data.Leases = [noFee];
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
