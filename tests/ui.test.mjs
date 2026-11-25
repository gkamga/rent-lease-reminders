import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { root } from './helpers/apps-script.mjs';

/** Minimal INC-05 dashboard response used by the UI tests. */
function dashboardFixture(overrides = {}) {
  return {
    success: true,
    period: '2026-12',
    generated_at: '2026-11-22T12:00:00.000Z',
    today: '2026-11-22',
    property_time_zone: 'America/New_York',
    readiness: {
      status: 'OPEN', stored_status: 'OPEN', display_status: 'OPEN',
      review_required: false, effective_ready: false, ready: false, revision: 12,
      marked_ready_at_display: '—',
      blockers: [{
        type: 'UNRECONCILED_PAYMENT',
        detail: 'Unreconciled payments allocated to 2026-12: PMT-00002',
        affected_tenants: [{tenant_id: 'T-002', tenant_name: 'Beta Tenant'}],
      }],
      affected_tenants: [{tenant_id: 'T-002', tenant_name: 'Beta Tenant'}],
      excluded_accounts: [{tenant_id: 'T-002', reason: 'Dispute over December payment'}],
    },
    kpis: {
      rent_charged_cents: 370000,
      reconciled_payments_applied_cents: 130000,
      current_unpaid_rent_cents: 240000,
      approved_unpaid_fee_cents: 4000,
      prior_balance_cents: 150000,
      unapplied_credit_cents: 5000,
      total_due_cents: 394000,
      net_due_after_credit_cents: 389000,
      unreconciled_payment_count: 1,
      unreconciled_payment_cents: 120000,
      proposed_fee_count: 1,
      proposed_fee_cents: 7000,
      posted_fee_count: 1,
      posted_fee_cents: 5000,
      waived_fee_count: 1,
      active_hold_count: 1,
      expiring_lease_count_60: 1,
      expiring_lease_count_90: 2,
      tenant_count: 3,
      active_tenant_count: 2,
      tenants_with_balance_count: 3,
      tenants_paid_in_full_count: 0,
      readiness_status: 'OPEN',
      readiness_stored_status: 'OPEN',
      readiness_review_required: false,
      readiness_revision: 12,
    },
    tenants: [
      {
        tenant_id: 'T-001', name: 'Alpha Tenant', property: 'Test Property', unit: 'Unit-1',
        active: true, current_rent_charged_cents: 150000, rent_reconciled_cents: 110000,
        current_rent_unpaid_cents: 40000, approved_fee_cents: 4000,
        prior_balance_cents: 150000, unapplied_credit_cents: 0,
        unreconciled_payment_cents: 0, total_due_cents: 194000,
        net_due_after_credit_cents: 194000, payment_status: 'PARTIAL',
        balance_status: 'OWING', has_prior_debt: true, has_fee_balance: true,
        has_unreconciled: false, has_credit: false,
      },
      {
        tenant_id: 'T-002', name: 'Beta Tenant', property: 'Test Property', unit: 'Unit-2',
        active: true, current_rent_charged_cents: 120000, rent_reconciled_cents: 0,
        current_rent_unpaid_cents: 120000, approved_fee_cents: 0,
        prior_balance_cents: 0, unapplied_credit_cents: 0,
        unreconciled_payment_cents: 120000, total_due_cents: 120000,
        net_due_after_credit_cents: 120000, payment_status: 'UNPAID',
        balance_status: 'OWING', has_prior_debt: false, has_fee_balance: false,
        has_unreconciled: true, has_credit: false,
      },
      {
        tenant_id: 'T-003', name: 'Gamma Tenant', property: 'Test Property', unit: 'Unit-3',
        active: false, current_rent_charged_cents: 100000, rent_reconciled_cents: 20000,
        current_rent_unpaid_cents: 80000, approved_fee_cents: 0,
        prior_balance_cents: 0, unapplied_credit_cents: 5000,
        unreconciled_payment_cents: 0, total_due_cents: 80000,
        net_due_after_credit_cents: 75000, payment_status: 'PARTIAL',
        balance_status: 'OWING', has_prior_debt: false, has_fee_balance: false,
        has_unreconciled: false, has_credit: true,
      },
    ],
    payments: [
      {
        payment_id: 'PMT-00001', tenant_id: 'T-001', tenant_name: 'Alpha Tenant',
        received_date: '2026-12-03', amount_cents: 110000, allocated_cents: 110000,
        unapplied_cents: 0, status: 'RECONCILED', reference: 'CLEARED-REF',
        reconciled_at: '2026-12-03T12:00:00-05:00', periods: ['2026-12'],
      },
      {
        payment_id: 'PMT-00002', tenant_id: 'T-002', tenant_name: 'Beta Tenant',
        received_date: '2026-12-04', amount_cents: 120000, allocated_cents: 120000,
        unapplied_cents: 0, status: 'UNRECONCILED', reference: 'PENDING-REF',
        reconciled_at: '', periods: ['2026-12'],
      },
      {
        payment_id: 'PMT-00003', tenant_id: 'T-003', tenant_name: 'Gamma Tenant',
        received_date: '2026-12-05', amount_cents: 50000, allocated_cents: 0,
        unapplied_cents: 50000, status: 'REVERSED', reference: 'REVERSED-REF',
        reconciled_at: '', periods: ['2026-12'],
      },
    ],
    payment_history_total_count: 3,
    holds: [{
      hold_id: 'HLD-001', tenant_id: 'T-002', tenant_name: 'Beta Tenant',
      rent_period_or_lease_id: '2026-12', scope_kind: 'PERIOD', scope_warning: '',
      reason: 'Dispute over December payment', active: true,
    }],
    fees: {proposed: [], posted: [], waived: [], proposed_count: 1,
      proposed_total_cents: 7000, posted_count: 1, posted_total_cents: 5000, waived_count: 1},
    expiring_leases: {
      within_60_count: 1, within_90_count: 2,
      leases: [{
        lease_id: 'L-002', tenant_id: 'T-002', tenant_name: 'Beta Tenant',
        property: 'Test Property', unit: 'Unit-2', end_date: '2026-12-20',
        days_remaining: 28, within_60_days: true, renewal_status: 'PENDING',
        superseded_by_lease_id: '', renewal_action_needed: true, rent_cents: 120000,
      }],
    },
    latest_run: {
      run_id: 'RUN-002', job_name: 'LEASE_RENEWAL', scheduled_for: '2026-11-20',
      started_at: '2026-11-20T09:00:00-05:00', ended_at: '2026-11-20T09:06:00-05:00',
      status: 'COMPLETED_TEST', eligible_count: 2, sent_count: 2,
      held_count: 0, failed_count: 0, error_summary: '', scheduler_configured: false,
    },
    exceptions: [
      {
        type: 'UNRECONCILED_PAYMENT', severity: 'HIGH',
        title: 'Unreconciled payment PMT-00002',
        detail: 'Beta Tenant · $1200.00 received 2026-12-04 is not yet trusted as paid',
        action_page: 'rent', payment_id: 'PMT-00002', tenant_id: 'T-002',
        amount_cents: 120000, period: '2026-12',
      },
      {
        type: 'ACTIVE_HOLD', severity: 'HIGH', title: 'Active dispute hold HLD-001',
        detail: 'Beta Tenant · scope 2026-12 · Dispute over December payment',
        action_page: 'fees', hold_id: 'HLD-001', tenant_id: 'T-002', period: '2026-12',
      },
      {
        type: 'LEASE_EXPIRING', severity: 'INFO', title: 'Lease L-002 expires in 28 days',
        detail: 'Beta Tenant · ends 2026-12-20 · renewal PENDING',
        action_page: 'leases', lease_id: 'L-002', tenant_id: 'T-002',
        end_date: '2026-12-20', days_remaining: 28, period: '2026-12',
      },
    ],
    summary: {
      tenant_count: 3, active_tenant_count: 2, tenants_with_balance_count: 3,
      tenants_paid_in_full_count: 0, exception_count: 3, data_quality_warning_count: 0,
    },
    data_quality_warnings: [],
    errors: [],
    ...overrides,
  };
}

/**
 * Load the inline UI script with a minimal DOM and a fake google.script.run.
 * Server calls are recorded and resolved synchronously, which lets the tests
 * assert exactly what the page sends to listTenants/getAuditLog.
 */
function loadUi(options = {}) {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  const scriptBlock = html.slice(
    html.indexOf('<script>') + '<script>'.length,
    html.lastIndexOf('</script>')
  );
  const health = {
    status: 'OK', version: '0.0.0-inc02', environment: 'DEV',
    dryRun: true, liveSendEnabled: false, emailEnabled: false, smsEnabled: false,
  };
  const token = "<?!= JSON.stringify(health).replace(/</g, '\\\\u003c') ?>";
  const rendered = scriptBlock.split(token).join(
    JSON.stringify(health).replace(/</g, '\\u003c')
  );

  const calls = [];
  const responses = {
    listProperties: [],
    listTenants: { tenants: [] },
    listLeases: [],
    getAuditLog: [],
    listCharges: { charges: [] },
    listPayments: { payments: [] },
    getDashboard: dashboardFixture(),
    getOutstandingBalances: {
      success: true,
      period: '2026-12',
      review_status: 'OPEN',
      balances: [],
      totals: {
        current_rent_unpaid_cents: 0,
        approved_fee_cents: 0,
        prior_balance_cents: 0,
        unapplied_credit_cents: 0,
        unreconciled_payment_cents: 0,
        total_due_cents: 0,
      },
    },
    detectUnpaidRentDiscrepancies: {
      success: true, tabPresent: true, discrepancyFree: true, rowsCompared: 0,
      mismatches: [], missingInTab: [], missingInProjection: [],
    },
    ...(options.responses || {}),
  };
  const failures = { ...(options.failures || {}) };

  function makeRunner(onSuccess, onFailure) {
    return new Proxy({}, {
      get(_target, method) {
        return function (...args) {
          calls.push({ method, args });
          if (failures[method] !== undefined) {
            if (onFailure) { onFailure({ message: failures[method] }); }
            return;
          }
          onSuccess(responses[method] !== undefined ? responses[method] : null);
        };
      },
    });
  }

  const elements = new Map();
  const defaultValues = {
    'tenant-search': '',
    'tenant-active-filter': 'active',
    'tenant-property-filter': '',
    'lease-status-filter': '',
    'lease-tenant-filter': '',
  };
  const placeholderOptions = {
    // Mirrors the placeholder markup in src/ui/Index.html so failed loads
    // can be tested against a control that is still usable.
    'lf-tenant': { value: '', textContent: 'Select tenant…' },
    'lease-tenant-filter': { value: '', textContent: 'All tenants' },
  };

  function makeElement(id) {
    const element = {
      id,
      value: defaultValues[id] !== undefined ? defaultValues[id] : '',
      textContent: '',
      checked: false,
      options: [],
      children: [],
      style: {},
      classList: { add() {}, remove() {}, contains() { return false; } },
      appendChild(child) {
        this.children.push(child);
        this.options.push(child);
      },
      addEventListener() {},
    };
    let innerHtml = '';
    Object.defineProperty(element, 'innerHTML', {
      get() { return innerHtml; },
      set(value) {
        innerHtml = value;
        // Setting innerHTML replaces all child nodes in a real browser.
        element.children = [];
        element.options = [];
        if (placeholderOptions[element.id]) {
          element.options.push({ ...placeholderOptions[element.id] });
          element.children.push(element.options[0]);
        }
      },
    });
    if (placeholderOptions[id]) {
      element.options.push({ ...placeholderOptions[id] });
      element.children.push(element.options[0]);
    }
    return element;
  }

  const document = {
    getElementById(id) {
      if (!elements.has(id)) { elements.set(id, makeElement(id)); }
      return elements.get(id);
    },
    createElement(tag) { return makeElement(tag); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener() {},
  };

  const sandbox = {
    document,
    google: {
      script: {
        run: {
          withSuccessHandler(onSuccess) {
            return {
              withFailureHandler(onFailure) {
                return makeRunner(onSuccess, onFailure);
              },
            };
          },
        },
      },
    },
    alert() {},
    confirm() { return true; },
    setTimeout() { return 0; },
    clearTimeout() {},
    console: { error() {}, log() {} },
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(rendered, context, { filename: 'src/ui/Index.html' });

  return {
    context,
    calls,
    elements,
    document,
    setResponse(method, value) { responses[method] = value; },
    setFailure(method, message) { failures[method] = message; },
    clearFailure(method) { delete failures[method]; },
  };
}

function tenantListCalls(calls) {
  return calls.filter(call => call.method === 'listTenants');
}

test('tenant status filter refreshes and sends an explicit inactive status', () => {
  const { context, calls, document } = loadUi();
  const initialCalls = tenantListCalls(calls).length;
  assert.ok(initialCalls >= 1, 'initial tenant load should call listTenants');

  document.getElementById('tenant-active-filter').value = 'inactive';
  context.loadTenants();

  let listCalls = tenantListCalls(calls);
  assert.equal(listCalls.length, initialCalls + 1, 'filter change must refetch tenants');
  let args = listCalls[listCalls.length - 1].args[0];
  assert.equal(args.activeStatus, 'inactive');
  assert.equal(args.activeOnly, false);
  assert.equal(context.state.tenantFilter.activeStatus, 'inactive');

  document.getElementById('tenant-active-filter').value = 'all';
  context.loadTenants();
  listCalls = tenantListCalls(calls);
  args = listCalls[listCalls.length - 1].args[0];
  assert.equal(args.activeStatus, 'all');

  document.getElementById('tenant-active-filter').value = 'active';
  context.loadTenants();
  listCalls = tenantListCalls(calls);
  args = listCalls[listCalls.length - 1].args[0];
  assert.equal(args.activeStatus, 'active');
  assert.equal(args.activeOnly, true);
});

test('an unknown tenant status falls back to all instead of hiding tenants silently', () => {
  const { context, calls, document } = loadUi();
  document.getElementById('tenant-active-filter').value = 'unexpected';
  context.loadTenants();
  const listCalls = tenantListCalls(calls);
  const args = listCalls[listCalls.length - 1].args[0];
  assert.equal(args.activeStatus, 'all');
  assert.equal(context.state.tenantFilter.activeStatus, 'all');
});

test('the System page renders missing or invalid audit times without throwing', () => {
  const { context, calls, document } = loadUi({
    responses: {
      getAuditLog: [
        { at: undefined, action: 'TENANT_UPDATED', entity_type: 'TENANT', entity_id: 'T-001' },
        { at: 'not-a-date', action: 'TENANT_CREATED', entity_type: 'TENANT', entity_id: 'T-002' },
        { at: '11/20/2026, 12:00 PM', action: 'LEASE_UPDATED', entity_type: 'LEASE', entity_id: 'L-001' },
      ],
    },
  });

  assert.doesNotThrow(() => context.loadSystemInfo());
  assert.ok(calls.some(call => call.method === 'getAuditLog'));

  const tbody = document.getElementById('audit-body');
  assert.equal(tbody.children.length, 3);
  // The page renders newest-first, so the array is reversed here.
  assert.ok(tbody.children[0].innerHTML.includes('11/20/2026, 12:00 PM'));
  assert.ok(tbody.children[1].innerHTML.includes('—'), 'invalid time uses the placeholder');
  assert.ok(tbody.children[2].innerHTML.includes('—'), 'missing time uses the placeholder');
});

test('the UI source no longer collapses inactive into a false activeOnly flag', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.ok(html.includes('activeStatus: activeFilter'));
  assert.equal(
    html.includes("state.tenantFilter.activeOnly = activeFilter !== 'all' && activeFilter !== 'inactive'"),
    false
  );
});

// =====================================================================
// INC-02 remediation: B-02 lease tenant selector
// =====================================================================

const sampleTenants = [
  { tenant_id: 'T-001', name: 'Alpha Tenant', active: true },
  { tenant_id: 'T-002', name: 'Beta Tenant', active: true },
  { tenant_id: 'T-003', name: 'Gamma Tenant', active: false },
];

function selectValues(element) {
  return element.options.map(option => option.value);
}

test('B-02: init loads an unfiltered tenant list and populates the lease selectors', () => {
  const { calls, document } = loadUi({
    responses: { listTenants: { tenants: sampleTenants, totalCount: sampleTenants.length } },
  });

  const allTenantCalls = calls.filter(
    call => call.method === 'listTenants' && call.args[0] && call.args[0].activeStatus === 'all'
  );
  assert.ok(allTenantCalls.length >= 1, 'init must request all tenants for the selectors');

  const leaseSelect = document.getElementById('lf-tenant');
  assert.deepEqual(selectValues(leaseSelect), ['', 'T-001', 'T-002', 'T-003']);
  assert.equal(leaseSelect.options.length, sampleTenants.length + 1);

  const leaseFilter = document.getElementById('lease-tenant-filter');
  assert.deepEqual(selectValues(leaseFilter), ['', 'T-001', 'T-002', 'T-003']);
});

test('B-02: filtering the tenant table does not remove lease selector options', () => {
  const { context, document, setResponse } = loadUi({
    responses: { listTenants: { tenants: sampleTenants } },
  });
  const before = selectValues(document.getElementById('lf-tenant'));

  document.getElementById('tenant-active-filter').value = 'inactive';
  setResponse('listTenants', { tenants: [sampleTenants[2]] });
  context.loadTenants();

  assert.deepEqual(selectValues(document.getElementById('lf-tenant')), before);
  assert.equal(context.state.allTenants.length, sampleTenants.length);
  assert.equal(context.state.tenants.length, 1);
});

test('B-02: a failed tenant load leaves a usable placeholder selector', () => {
  const { document } = loadUi({ failures: { listTenants: 'network unavailable' } });

  const leaseSelect = document.getElementById('lf-tenant');
  assert.deepEqual(selectValues(leaseSelect), ['']);
  assert.equal(leaseSelect.options[0].textContent, 'Select tenant…');
  assert.deepEqual(selectValues(document.getElementById('lease-tenant-filter')), ['']);
});

test('B-02: editing an existing lease preserves its selected tenant', () => {
  const lease = {
    lease_id: 'L-001',
    tenant_id: 'T-002',
    tenant_name: 'Beta Tenant',
    start_date: '2026-01-01',
    end_date: '2027-01-01',
    rent_cents: 150000,
    due_day: 1,
    status: 'ACTIVE',
    renewal_status: '',
    late_fee_policy_id: '',
  };
  const { context, document } = loadUi({
    responses: {
      listTenants: { tenants: sampleTenants },
      getLease: lease,
    },
  });

  context.openLeaseForm('L-001');

  assert.equal(document.getElementById('lf-tenant').value, 'T-002');
  assert.equal(document.getElementById('lease-modal').style.display, 'flex');
});

test('B-02: creating a tenant refreshes the lease tenant selector', () => {
  const { context, document, setResponse } = loadUi({
    responses: {
      listProperties: [{ property_id: 'P1', property_label: 'Property One' }],
      listTenants: { tenants: [sampleTenants[0]] },
      saveTenant: { success: true, isNew: true, tenant_id: 'T-002' },
    },
  });

  assert.deepEqual(selectValues(document.getElementById('lf-tenant')), ['', 'T-001']);

  document.getElementById('tf-name').value = 'Beta Tenant';
  document.getElementById('tf-property').value = 'P1';
  setResponse('listTenants', { tenants: sampleTenants });
  context.saveTenantForm();

  assert.deepEqual(selectValues(document.getElementById('lf-tenant')), ['', 'T-001', 'T-002', 'T-003']);
});

test('B-02: a selector refresh keeps the tenant currently chosen for an edit', () => {
  const { context, document } = loadUi({
    responses: { listTenants: { tenants: sampleTenants } },
  });

  const leaseSelect = document.getElementById('lf-tenant');
  leaseSelect.value = 'T-002';
  context.refreshTenantSelectors();

  assert.equal(leaseSelect.value, 'T-002');
});

test('B-02: the UI initializes both data sources before the tenant table load', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.ok(html.includes('loadProperties(done)'));
  assert.ok(html.includes('loadAllTenants(done)'));
  assert.equal(html.includes('loadTenantSelectors'), false);
  // The unfiltered list, not the filtered table state, feeds the selector.
  assert.ok(html.includes('var tenants = state.allTenants || [];'));
});

// =====================================================================
// INC-03: rent ledger and payment interface
// =====================================================================

test('INC-03: the Rent page renders rent, fees, prior debt, credits and total due separately', () => {
  const { context, document } = loadUi({
    responses: {
      getOutstandingBalances: {
        success: true,
        period: '2026-12',
        review_status: 'OPEN',
        totals: {
          current_rent_unpaid_cents: 40000,
          approved_fee_cents: 5000,
          prior_balance_cents: 1200,
          unapplied_credit_cents: 1000,
          unreconciled_payment_cents: 2500,
          total_due_cents: 46200,
        },
        balances: [{
          tenant_id: 'T-001',
          name: 'Jordan Example',
          current_rent_unpaid_cents: 40000,
          approved_fee_cents: 5000,
          prior_balance_cents: 1200,
          unapplied_credit_cents: 1000,
          unreconciled_payment_cents: 2500,
          total_due_cents: 46200,
        }],
      },
    },
  });

  document.getElementById('rp-period').value = '2026-12';
  context.loadRentPage();

  const summary = document.getElementById('rp-summary').innerHTML;
  assert.ok(summary.includes('Current rent unpaid'));
  assert.ok(summary.includes('$400.00'));
  assert.ok(summary.includes('Approved fees'));
  assert.ok(summary.includes('$50.00'));
  assert.ok(summary.includes('Older balance'));
  assert.ok(summary.includes('$12.00'));
  assert.ok(summary.includes('Unapplied credit'));
  assert.ok(summary.includes('$10.00'));
  assert.ok(summary.includes('$462.00'));

  const body = document.getElementById('rp-balance-body');
  assert.equal(body.children.length, 1);
  assert.ok(body.children[0].innerHTML.includes('Jordan Example'));
  assert.ok(body.children[0].innerHTML.includes('$400.00'));
  assert.ok(body.children[0].innerHTML.includes('$462.00'));
  assert.equal(context.state.rentPeriod, '2026-12');
});

test('INC-03: unreconciled payments expose reconcile, reverse and replace actions', () => {
  const { context, document } = loadUi({
    responses: {
      listPayments: {
        payments: [{
          payment_id: 'PMT-00190',
          tenant_id: 'T-001',
          tenant_name: 'Jordan Example',
          received_date: '2026-12-04',
          amount_cents: 110000,
          reference: 'TEST-REF-1',
          status: 'UNRECONCILED',
          allocated_cents: 110000,
          unapplied_cents: 0,
          periods: ['2026-12'],
        }],
      },
    },
  });

  context.renderPaymentTable([{
    payment_id: 'PMT-00190',
    tenant_id: 'T-001',
    tenant_name: 'Jordan Example',
    received_date: '2026-12-04',
    amount_cents: 110000,
    reference: 'TEST-REF-1',
    status: 'UNRECONCILED',
    allocated_cents: 110000,
    unapplied_cents: 0,
    periods: ['2026-12'],
  }]);

  const body = document.getElementById('rp-payment-body');
  assert.equal(body.children.length, 1);
  const html = body.children[0].innerHTML;
  assert.ok(html.includes('PMT-00190'));
  assert.ok(html.includes('Reconcile'));
  assert.ok(html.includes('Reverse'));
  assert.ok(html.includes('Replace'));
  assert.ok(html.includes('$1100.00'));
  assert.ok(html.includes('UNRECONCILED'));
});

test('INC-03: dollars are converted to integer cents without floating-point drift', () => {
  const { context } = loadUi();
  assert.equal(context.dollarsToCents('1100.00'), 110000);
  assert.equal(context.dollarsToCents('400.01'), 40001);
  assert.equal(context.dollarsToCents('0'), null);
  assert.equal(context.dollarsToCents('-5'), null);
  assert.equal(context.dollarsToCents('abc'), null);
  assert.equal(context.formatMoney(40000), '$400.00');
  assert.equal(context.formatMoney(5), '$0.05');
});

test('INC-03: the UI source wires the ledger RPCs and never writes Unpaid Rent', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  for (const marker of [
    'data-page="rent"',
    'generateRentCharges',
    'generateNextMonthCharges',
    'recordPayment',
    'reconcilePayment',
    'reversePayment',
    'replacePayment',
    'getOutstandingBalances',
    'detectUnpaidRentDiscrepancies',
    'getTenantAccount',
  ]) {
    assert.ok(html.includes(marker), `missing UI marker ${marker}`);
  }
  // The protected tab is read-only in INC-03; the client must never send it
  // to a write path.
  assert.equal(html.includes("setRows_('Unpaid Rent'"), false);
  assert.equal(html.includes('saveUnpaidRent'), false);
});

// =====================================================================
// INC-04: fees and reconciliation
// =====================================================================

test('INC-04: the Fees page renders reconciliation status, blockers and excluded accounts', () => {
  const { context, document } = loadUi({
    responses: {
      getReconciliationStatus: {
        success: true, period: '2026-12', status: 'OPEN', ready: false,
        blockers: [{ type: 'UNRECONCILED_PAYMENT', detail: 'Unreconciled payments allocated to 2026-12: PMT-00190' }],
        excludedAccounts: [{ tenant_id: 'T-012', reason: 'Payment dispute, November only', hold_id: 'HLD-001' }],
        pendingFeeReviews: [],
      },
      listLateFeeCandidates: { candidates: [], totalCount: 0 },
      listFeePolicies: [],
      listHolds: { holds: [], totalCount: 0 },
    },
  });
  document.getElementById('fr-period').value = '2026-12';
  context.loadFeesPage();
  const status = document.getElementById('fr-recon-status').innerHTML;
  assert.ok(status.includes('OPEN'));
  assert.ok(status.includes('PMT-00190'));
  assert.ok(status.includes('T-012'));
});

test('INC-04: PROPOSED candidates expose approve, adjust and waive actions', () => {
  const { context, document } = loadUi();
  context.renderFeeCandidates({ candidates: [{
    charge_id: 'C-00211', tenant_id: 'T-001', tenant_name: 'Jordan Example',
    unpaid_rent_at_deadline_cents: 40000, amount_cents: 15000,
    policy_id: 'FP-FIX150', status: 'PROPOSED',
  }]});
  const html = document.getElementById('fr-candidate-body').children[0].innerHTML;
  assert.ok(html.includes('Approve'));
  assert.ok(html.includes('Adjust'));
  assert.ok(html.includes('Waive'));
  assert.ok(html.includes('$150.00'));
  assert.ok(html.includes('PROPOSED'));
});

test('INC-04: the Fees page wires the fee, hold and reconciliation RPCs', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  for (const marker of [
    'data-page="fees"', 'generateLateFeeCandidates', 'approveLateFee', 'waiveLateFee',
    'adjustLateFee', 'placeHold', 'clearHold', 'markPeriodReady', 'getReconciliationStatus',
    'listLateFeeCandidates', 'listFeePolicies',
  ]) {
    assert.ok(html.includes(marker), `missing UI marker ${marker}`);
  }
});

test('INC-04: the Fees page requests holds that apply to the selected period', () => {
  const { context, document, calls } = loadUi({
    responses: { listHolds: { holds: [], totalCount: 0, warnings: [] } },
  });
  document.getElementById('fr-period').value = '2026-12';
  context.loadFeesPage();
  const call = calls.find(entry => entry.method === 'listHolds');
  assert.ok(call, 'the Fees page must load holds');
  assert.deepEqual(JSON.parse(JSON.stringify(call.args[0])), { period: '2026-12' },
    'holds are requested by period so lease-scoped holds covering the period are included');
});

test('INC-04: the holds table distinguishes period, lease and unrecognized scopes', () => {
  const { context, document } = loadUi();
  context.renderHolds([
    {
      hold_id: 'HLD-003', tenant_id: 'T-005', tenant_name: 'Jordan Example',
      rent_period_or_lease_id: '2027-01', scope_kind: 'PERIOD', scope_warning: '',
      reason: 'January dispute', active: true,
    },
    {
      hold_id: 'HLD-004', tenant_id: 'T-005', tenant_name: 'Jordan Example',
      rent_period_or_lease_id: 'L-005', scope_kind: 'LEASE', scope_warning: '',
      reason: 'Lease dispute', active: true,
    },
    {
      hold_id: 'HLD-005', tenant_id: 'T-006', tenant_name: 'Legacy Row',
      rent_period_or_lease_id: '2027-01-15', scope_kind: 'INVALID',
      scope_warning: 'Scope "2027-01-15" is not a YYYY-MM period or a known lease.',
      reason: 'Legacy date', active: true,
    },
  ]);

  const body = document.getElementById('fr-hold-body');
  assert.equal(body.children.length, 3);
  assert.equal(document.getElementById('fr-hold-wrap').style.display, 'block');

  assert.ok(body.children[0].innerHTML.includes('2027-01'));
  assert.ok(body.children[0].innerHTML.includes('period'));
  assert.ok(body.children[1].innerHTML.includes('L-005'));
  assert.ok(body.children[1].innerHTML.includes('lease'));
  assert.ok(body.children[2].innerHTML.includes('2027-01-15'));
  assert.ok(body.children[2].innerHTML.includes('unrecognized'));
  assert.ok(body.children[0].innerHTML.includes('Clear'));
});

// =====================================================================
// INC-05: dashboard and operator review
// =====================================================================

test('INC-05: the dashboard is the landing page and renders period KPIs', () => {
  const { context, document, calls } = loadUi({
    responses: { getDashboard: dashboardFixture() },
  });

  document.getElementById('dash-period').value = '2026-12';
  context.loadDashboard();
  const dashboardCalls = calls.filter(call => call.method === 'getDashboard');
  assert.deepEqual(dashboardCalls[dashboardCalls.length - 1].args, ['2026-12']);

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.ok(kpis.includes('Rent charged'));
  assert.ok(kpis.includes('$3700.00'));
  assert.ok(kpis.includes('Reconciled payments applied'));
  assert.ok(kpis.includes('$1300.00'));
  assert.ok(kpis.includes('Current unpaid rent'));
  assert.ok(kpis.includes('$2400.00'));
  assert.ok(kpis.includes('Prior-period debt'));
  assert.ok(kpis.includes('$1500.00'));
  assert.ok(kpis.includes('Total due'));
  assert.ok(kpis.includes('$3940.00'));
  assert.ok(kpis.includes('Unreconciled'));
  assert.ok(kpis.includes('Proposed fees'));
  assert.ok(kpis.includes('Posted fees'));
  const readinessBadge = document.getElementById('dash-readiness-badge');
  assert.equal(readinessBadge.textContent, 'OPEN · revision 12');
  assert.ok(readinessBadge.className.includes('badge-status'),
    'OPEN stays visually distinct from READY and REVIEW REQUIRED');
  assert.equal(readinessBadge.className.includes('badge-active'), false);
  assert.equal(document.getElementById('dash-content').style.display, 'block');
  assert.equal(document.getElementById('dash-loading').style.display, 'none');

  const body = document.getElementById('dash-tenant-body');
  assert.equal(body.children.length, 3, 'all tenants render, highest amount due first');
  assert.ok(body.children[0].innerHTML.includes('Alpha Tenant'));
  assert.ok(body.children[0].innerHTML.includes('$1940.00'));
  assert.ok(body.children[0].innerHTML.includes('$1500.00'), 'prior debt is separate');
  assert.ok(body.children[0].innerHTML.includes('$400.00'), 'current unpaid rent is separate');
  assert.ok(body.children[1].innerHTML.includes('$1200.00'), 'unreconciled amount is visible');

  document.getElementById('dash-status-filter').value = 'prior';
  context.renderDashboardTenants();
  assert.equal(body.children.length, 1);
  assert.ok(body.children[0].innerHTML.includes('Alpha Tenant'));

  document.getElementById('dash-status-filter').value = 'all';
  document.getElementById('dash-search').value = 'beta';
  context.renderDashboardTenants();
  assert.equal(body.children.length, 1);
  assert.ok(body.children[0].innerHTML.includes('Beta Tenant'));
  assert.equal(document.getElementById('dash-tenant-count').textContent,
    'Showing 1 of 3 tenants');
});

test('INC-05: payment history distinguishes states and the queue routes to workflows', () => {
  const { context, document } = loadUi({
    responses: { getDashboard: dashboardFixture() },
  });

  const paymentBody = document.getElementById('dash-payment-body');
  assert.equal(paymentBody.children.length, 3);
  const paymentHtml = paymentBody.children.map(row => row.innerHTML).join(' ');
  assert.ok(paymentHtml.includes('RECONCILED'));
  assert.ok(paymentHtml.includes('UNRECONCILED'));
  assert.ok(paymentHtml.includes('REVERSED'));
  assert.ok(paymentHtml.includes('PMT-00002'));

  const exceptions = document.getElementById('dash-exceptions').innerHTML;
  assert.ok(exceptions.includes('Unreconciled payment PMT-00002'));
  assert.ok(exceptions.includes('Active dispute hold HLD-001'));
  assert.ok(exceptions.includes('Lease L-002 expires in 28 days'));
  assert.ok(exceptions.includes('Open Rent &amp; Payments'));
  assert.ok(exceptions.includes('Review in Fees'));
  assert.ok(exceptions.includes('Open Leases'));
  assert.equal(document.getElementById('dash-exception-count').textContent,
    '3 item(s) need review');

  context.navigateDashboard('fees', '2026-12');
  assert.equal(document.getElementById('fr-period').value, '2026-12');

  context.navigateDashboard('rent', '2026-11');
  assert.equal(document.getElementById('rp-period').value, '2026-11');
});

test('INC-05: READY with no blockers stays green', () => {
  const base = dashboardFixture();
  const ready = dashboardFixture({
    readiness: {
      status: 'READY', stored_status: 'READY', display_status: 'READY',
      review_required: false, effective_ready: true, ready: true, revision: 108,
      marked_ready_at_display: '12/06/2026, 08:00 AM',
      blockers: [], affected_tenants: [], excluded_accounts: [],
    },
    kpis: {
      ...base.kpis,
      readiness_status: 'READY', readiness_stored_status: 'READY',
      readiness_review_required: false, readiness_revision: 108,
    },
  });
  const { context, document } = loadUi({ responses: { getDashboard: ready } });
  context.loadDashboard();

  const badge = document.getElementById('dash-readiness-badge');
  assert.equal(badge.textContent, 'READY · revision 108');
  assert.ok(badge.className.includes('badge-active'));
  assert.equal(badge.className.includes('badge-warning'), false);

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.ok(kpis.includes(
    'summary-tile good"><div class="summary-label">Month readiness</div>' +
    '<div class="summary-value">READY · rev 108'),
    'a blocker-free READY period stays green');

  const panel = document.getElementById('dash-readiness').innerHTML;
  assert.ok(panel.includes('No readiness blockers.'));
  assert.equal(panel.includes('Review required'), false);
});

test('INC-05: READY with active blockers displays REVIEW REQUIRED and names affected tenants', () => {
  const base = dashboardFixture();
  const readyWithHold = dashboardFixture({
    readiness: {
      status: 'READY', stored_status: 'READY', display_status: 'REVIEW REQUIRED',
      review_required: true, effective_ready: false, ready: false, revision: 91,
      marked_ready_at_display: '11/20/2026, 06:00 PM',
      blockers: [{
        type: 'ACTIVE_HOLD',
        detail: 'Active dispute holds block 2026-11: HLD-001',
        holdIds: ['HLD-001'],
        affected_tenants: [{tenant_id: 'T-012', tenant_name: 'Jamie Trial'}],
      }],
      affected_tenants: [{tenant_id: 'T-012', tenant_name: 'Jamie Trial'}],
      excluded_accounts: [{
        tenant_id: 'T-012', hold_id: 'HLD-001', scope: '2026-11',
        reason: 'Payment dispute, November only',
      }],
    },
    kpis: {
      ...base.kpis,
      readiness_status: 'REVIEW REQUIRED', readiness_stored_status: 'READY',
      readiness_review_required: true, readiness_revision: 91,
    },
    exceptions: [{
      type: 'MONTH_REVIEW_REQUIRED', severity: 'HIGH',
      title: '2026-11 needs review before it is operational',
      detail: 'Stored reconciliation status is READY, but current blockers invalidate its operational readiness: ACTIVE_HOLD',
      action_page: 'fees', period: '2026-11',
    }],
  });
  const { context, document } = loadUi({ responses: { getDashboard: readyWithHold } });
  context.loadDashboard();

  const badge = document.getElementById('dash-readiness-badge');
  assert.equal(badge.textContent, 'REVIEW REQUIRED · revision 91');
  assert.ok(badge.className.includes('badge-warning'));
  assert.equal(badge.className.includes('badge-active'), false,
    'REVIEW REQUIRED must never be shown as green READY');

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.ok(kpis.includes(
    'summary-tile pending"><div class="summary-label">Month readiness</div>' +
    '<div class="summary-value">REVIEW REQUIRED · rev 91'));
  assert.equal(kpis.includes(
    'summary-tile good"><div class="summary-label">Month readiness'), false);

  const panel = document.getElementById('dash-readiness').innerHTML;
  assert.ok(panel.includes('REVIEW REQUIRED'));
  assert.ok(panel.includes('Stored reconciliation'));
  assert.ok(panel.includes('READY'));
  assert.ok(panel.includes('stored reconciliation status is READY'),
    'the panel explains the stored READY gate');
  assert.ok(panel.includes('current blockers invalidate'));
  assert.ok(panel.includes('has not been changed'));
  assert.ok(panel.includes('Current blockers invalidating READY'));
  assert.ok(panel.includes('HLD-001'));
  assert.ok(panel.includes('T-012'));
  assert.ok(panel.includes('Jamie Trial'));

  const exceptions = document.getElementById('dash-exceptions').innerHTML;
  assert.ok(exceptions.includes('needs review before it is operational'));
  assert.ok(exceptions.includes('Review in Fees'));
});

test('INC-05: a failed dashboard load shows an error state instead of a blank page', () => {
  const { context, document } = loadUi({ failures: { getDashboard: 'server unavailable' } });
  context.loadDashboard();
  assert.equal(document.getElementById('dash-error').style.display, 'block');
  assert.ok(document.getElementById('dash-error').textContent.includes('server unavailable'));
  assert.equal(document.getElementById('dash-content').style.display, 'none');
  assert.equal(document.getElementById('dash-loading').style.display, 'none');
});

/** Minimal INC-06 notification preview used by the Notifications page tests. */
function notificationFixture(overrides = {}) {
  return {
    success: true,
    mode: 'DRY_RUN',
    run_date: '2026-12-06',
    property_time_zone: 'America/New_York',
    generated_at: '2026-12-06T08:30:00-05:00',
    settings: { require_ready: true, fee_only_enabled: false, run_window_local: '09:00' },
    due_types: ['OVERDUE_RENT'],
    workflows: {
      OVERDUE_RENT: {
        due: true, target_period: '2026-12',
        stored_readiness: 'READY', effective_ready: true,
        blockers: [], excluded_accounts: [],
        counts: {
          eligible_tenants: 1, email_sendable: 1, sms_sendable: 0, total_sendable: 1,
          suppressed_channel_rows: 1, held_channel_rows: 0, failed_channel_rows: 0,
        },
        reason_counts: {ELIGIBLE: 1, SMS_NO_CONSENT_OPTOUT_OR_NUMBER: 1},
        decisions: [
          {
            event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL', notice_type: 'OVERDUE_RENT',
            tenant_id: 'T-001', tenant_name: 'Alpha Tenant', lease_id: 'L-001',
            rent_period_or_lease_end: '2026-12', channel: 'EMAIL',
            decision: 'SEND_IN_DRY_RUN', reason_code: 'ELIGIBLE', reason_detail: '',
            recipient: 'tenant001@rent-fixture.test', recipient_masked: 'te***@rent-fixture.test',
            amount_snapshot_cents: 45000,
            amount_breakdown: {unpaid_rent_cents: 40000, unpaid_fee_cents: 5000, prior_balance_cents: 0},
            template_id: 'TMPL-03', template_version: '1.0-fixture',
            subject_preview: 'Balance', body_preview: 'Body', duplicate_status: 'NONE',
            hold_ids: [], hold_applied: false, warnings: [],
          },
          {
            event_key: 'OVERDUE_RENT|T-001|2026-12|SMS', notice_type: 'OVERDUE_RENT',
            tenant_id: 'T-001', tenant_name: 'Alpha Tenant', lease_id: 'L-001',
            rent_period_or_lease_end: '2026-12', channel: 'SMS',
            decision: 'SUPPRESS', reason_code: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
            reason_detail: 'No consent.', recipient: '', recipient_masked: '',
            amount_snapshot_cents: 45000,
            amount_breakdown: {unpaid_rent_cents: 40000, unpaid_fee_cents: 5000, prior_balance_cents: 0},
            template_id: '', template_version: '', subject_preview: '', body_preview: '',
            duplicate_status: 'NONE', hold_ids: [], hold_applied: false, warnings: [],
          },
        ],
      },
    },
    warnings: [],
    errors: [],
    ...overrides,
  };
}

function notificationStatusFixture() {
  return {
    success: true, mode: 'DRY_RUN', today: '2026-12-06', run_date: '2026-12-06',
    property_time_zone: 'America/New_York', due_types: ['OVERDUE_RENT'],
    workflows: [{notice_type: 'OVERDUE_RENT', due: true, evidence_status: 'NOT_RECORDED'}],
    missed: [], scheduler_configured: false, errors: [],
  };
}

test('INC-06/INC-07: the Notifications page exposes dry-run and email controls', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  for (const marker of [
    'data-page="notifications"',
    'id="page-notifications" class="page"',
    'DRY RUN — NO MESSAGE SENT',
    'id="nt-date"',
    'aria-label="Notification run date"',
    'id="nt-preview"',
    'id="nt-record"',
    'id="nt-type-upcoming"',
    'id="nt-type-overdue"',
    'id="nt-type-renewal"',
    'id="nt-filter-type"',
    'id="nt-filter-channel"',
    'id="nt-filter-decision"',
    'id="nt-filter-reason"',
    'class="table-wrap"',
    'no send, retry, provider, trigger',
    'id="nt-email-card"',
    'id="nt-delivery-badge"',
    'id="nt-kill-banner"',
    'id="nt-test-controls"',
    'id="nt-recovery-controls"',
    'id="nt-email-exception-body"',
    'id="nt-email-plan-body"',
    'ACCEPTED means accepted by Google',
  ]) {
    assert.ok(html.includes(marker), `missing notifications marker ${marker}`);
  }
  const start = html.indexOf('// Notifications (INC-06 dry run)');
  const end = html.indexOf('// Utility');
  assert.ok(start > -1 && end > start, 'notification script block must be identifiable');
  const script = html.slice(start, end);
  assert.ok(script.includes("serverCall('previewNotifications'"));
  assert.ok(script.includes("serverCall('runNotificationDryRun'"));
  assert.ok(script.includes("serverCall('getNotificationScheduleStatus'"));
  for (const forbidden of [
    'sendNotification', 'retryNotification', 'postLateFee', 'MailApp', 'GmailApp',
    'UrlFetchApp', 'ScriptApp', 'approveLateFee', 'markPeriodReady',
    'installDailyScheduler_', 'removeDailyScheduler_', 'dailyDispatcher_', 'newTrigger',
  ]) {
    assert.equal(script.includes(forbidden), false,
      `notification page must not reference ${forbidden}`);
  }
  for (const forbidden of ['installDailyScheduler_', 'removeDailyScheduler_',
    'dailyDispatcher_', 'ScriptApp', 'newTrigger']) {
    assert.equal(html.includes(forbidden), false,
      `the page must not expose trigger management: ${forbidden}`);
  }
});

test('INC-06: preview renders the dry-run summary and decision filters', () => {
  const { context, document, calls } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      previewNotifications: notificationFixture(),
    },
  });

  context.showPage('notifications');
  assert.equal(document.getElementById('nt-date').value, '2026-12-06');

  document.getElementById('nt-type-upcoming').checked = true;
  document.getElementById('nt-type-overdue').checked = true;
  document.getElementById('nt-type-renewal').checked = true;
  context.previewNotificationDryRun();

  const previewCalls = calls.filter(call => call.method === 'previewNotifications');
  assert.equal(previewCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(previewCalls[0].args)), ['2026-12-06',
    {types: ['UPCOMING_RENT', 'OVERDUE_RENT', 'LEASE_RENEWAL']}]);

  const summary = document.getElementById('nt-summary').innerHTML;
  assert.ok(summary.includes('Eligible tenants'));
  assert.ok(summary.includes('Email planned'));
  assert.ok(summary.includes('SMS planned'));
  assert.ok(summary.includes('Suppressed rows'));
  assert.ok(document.getElementById('nt-content').style.display, 'content is visible');

  const body = document.getElementById('nt-decision-body');
  assert.equal(body.children.length, 2);
  assert.ok(body.children[0].innerHTML.includes('TMPL-03'), 'per-decision template detail');
  assert.ok(body.children[0].innerHTML.includes('duplicate'), 'per-decision duplicate status');
  assert.ok(body.children[0].innerHTML.includes('Rent $400.00'), 'per-decision amount breakdown');
  assert.ok(document.getElementById('nt-readiness').innerHTML.includes('DRY RUN — NO MESSAGE SENT'),
    'every workflow carries the dry-run badge');

  document.getElementById('nt-filter-channel').value = 'EMAIL';
  context.renderNotificationDecisions();
  assert.equal(body.children.length, 1);
  assert.ok(body.children[0].innerHTML.includes('te***@rent-fixture.test'));
  assert.ok(body.children[0].innerHTML.includes('OVERDUE_RENT|T-001|2026-12|EMAIL'));

  document.getElementById('nt-filter-channel').value = 'all';
  document.getElementById('nt-filter-decision').value = 'SUPPRESS';
  context.renderNotificationDecisions();
  assert.equal(body.children.length, 1);
  assert.ok(body.children[0].innerHTML.includes('SMS_NO_CONSENT_OPTOUT_OR_NUMBER'));

  document.getElementById('nt-filter-decision').value = 'all';
  document.getElementById('nt-filter-reason').value = 'no_such_reason';
  context.renderNotificationDecisions();
  assert.equal(body.children.length, 0);
  assert.equal(document.getElementById('nt-empty').style.display, 'block');
});

test('INC-06: recording a dry run states that no message was sent', () => {
  const recorded = notificationFixture({
    recorded: {OVERDUE_RENT: 'RUN-20261206-OVERDUE_RENT-DRY'},
    already_recorded: {},
  });
  const { context, document, calls } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      runNotificationDryRun: recorded,
    },
  });
  context.showPage('notifications');
  document.getElementById('nt-type-upcoming').checked = true;
  document.getElementById('nt-type-overdue').checked = true;
  document.getElementById('nt-type-renewal').checked = true;
  context.recordNotificationDryRun();

  const recordCalls = calls.filter(call => call.method === 'runNotificationDryRun');
  assert.equal(recordCalls.length, 1);
  const readiness = document.getElementById('nt-readiness').innerHTML;
  assert.ok(readiness.includes('RunLog and AuditLog were written'));
  assert.ok(readiness.includes('no message was sent'));
  assert.ok(document.getElementById('nt-summary').innerHTML.includes('RUN-20261206-OVERDUE_RENT-DRY'));
});

test('INC-06: a failed preview shows an error state instead of a blank page', () => {
  const { context, document } = loadUi({
    responses: { getNotificationScheduleStatus: notificationStatusFixture() },
    failures: { previewNotifications: 'server unavailable' },
  });
  context.showPage('notifications');
  document.getElementById('nt-date').value = '2026-12-06';
  context.previewNotificationDryRun();
  assert.equal(document.getElementById('nt-content').style.display, 'none');
  assert.ok(document.getElementById('nt-error').textContent.includes('Error previewing'));
});

test('INC-06: the latest dashboard run distinguishes a dry run', () => {
  const base = dashboardFixture();
  const fixture = dashboardFixture({
    latest_run: {
      run_id: 'RUN-20261206-OVERDUE_RENT-DRY', job_name: 'OVERDUE_RENT',
      scheduled_for: '2026-12-06', started_at: '2026-12-06T09:00:00-05:00',
      ended_at: '2026-12-06T09:00:01-05:00', status: 'DRY_RUN_COMPLETE', mode: 'DRY_RUN',
      eligible_count: 32, sent_count: 0, held_count: 43, failed_count: 0,
      error_summary: '', scheduler_configured: false,
    },
  });
  assert.equal(base.latest_run.mode, undefined);
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  document.getElementById('dash-period').value = '2026-12';
  context.loadDashboard();
  const run = document.getElementById('dash-run').innerHTML;
  assert.ok(run.includes('DRY_RUN'));
  assert.ok(run.includes('DRY_RUN_COMPLETE'));
  assert.ok(run.includes('Scheduler not installed'));
  assert.ok(run.includes('no message was sent'));
});

test('INC-05: the dashboard source is accessible, mobile-ready and read-only', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  for (const marker of [
    'data-page="dashboard"',
    'id="page-dashboard" class="page active"',
    'aria-label="Rent period"',
    'aria-current="page"',
    'class="sr-only"',
    ':focus-visible',
    'class="table-wrap"',
    'onchange="loadDashboard()"',
    'loadDashboard();',
  ]) {
    assert.ok(html.includes(marker), `missing dashboard marker ${marker}`);
  }
  assert.equal(html.includes('id="page-tenants" class="page active"'), false,
    'the dashboard, not the tenant list, is the default page');

  const start = html.indexOf('// Dashboard (INC-05)');
  const end = html.indexOf('// Tenant CRUD');
  assert.ok(start > -1 && end > start, 'dashboard script block must be identifiable');
  const dashboardScript = html.slice(start, end);
  assert.ok(dashboardScript.includes("serverCall('getDashboard'"));
  for (const forbidden of [
    "serverCall('recordPayment'", "serverCall('reconcilePayment'",
    "serverCall('reversePayment'", "serverCall('approveLateFee'",
    "serverCall('waiveLateFee'", "serverCall('placeHold'",
    "serverCall('markPeriodReady'", "serverCall('importData'",
  ]) {
    assert.equal(dashboardScript.includes(forbidden), false,
      `dashboard must not call mutation RPC ${forbidden}`);
  }
});

// ---------------------------------------------------------------------------
// INC-07 email delivery panel
// ---------------------------------------------------------------------------

function emailDeliveryFixture(overrides = {}) {
  return {
    success: true,
    mode: 'TEST',
    environment: 'DEV',
    kill_switch: false,
    configuration_ok: true,
    configuration_reason: '',
    quota_configured_reserve: 2,
    quota: { ok: true, remaining: 42 },
    runs: [],
    exceptions: [{
      event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL',
      notice_type: 'OVERDUE_RENT',
      recipient_masked: 'te***@rent-fixture.test',
      amount_snapshot_cents: 45000,
      status: 'FAILED',
      error_code: 'EMAIL_PROVIDER_REJECTED',
    }],
    scheduler_installed: false,
    ...overrides,
  };
}

test('INC-07: the delivery panel shows mode-specific controls and a kill-switch banner', () => {
  const testUi = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture(),
    },
  });
  testUi.context.showPage('notifications');
  assert.equal(testUi.document.getElementById('nt-delivery-badge').textContent, 'TEST');
  assert.equal(testUi.document.getElementById('nt-test-controls').style.display, 'block');
  assert.equal(testUi.document.getElementById('nt-recovery-controls').style.display, 'none');
  assert.equal(testUi.document.getElementById('nt-kill-banner').style.display, 'none');

  const liveUi = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture({ mode: 'LIVE' }),
    },
  });
  liveUi.context.showPage('notifications');
  assert.equal(liveUi.document.getElementById('nt-test-controls').style.display, 'none');
  assert.equal(liveUi.document.getElementById('nt-recovery-controls').style.display, 'block');

  const killed = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture({ mode: 'LIVE', kill_switch: true }),
    },
  });
  killed.context.showPage('notifications');
  assert.equal(killed.document.getElementById('nt-kill-banner').style.display, 'block');
  assert.equal(killed.document.getElementById('nt-test-controls').style.display, 'none');
  assert.equal(killed.document.getElementById('nt-recovery-controls').style.display, 'none');
});

test('INC-07: delivery exceptions are rendered masked and escape HTML', () => {
  const { context, document } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture({
        exceptions: [{
          event_key: '<img src=x onerror=alert(1)>',
          notice_type: 'OVERDUE_RENT',
          recipient_masked: 'te***@rent-fixture.test',
          amount_snapshot_cents: 45000,
          status: 'UNKNOWN_REVIEW',
          error_code: 'EMAIL_PROVIDER_OUTCOME_UNKNOWN',
        }],
      }),
    },
  });
  context.showPage('notifications');
  const body = document.getElementById('nt-email-exception-body');
  assert.equal(body.children.length, 1);
  const rendered = body.children[0].innerHTML;
  assert.ok(rendered.includes('te***@rent-fixture.test'));
  assert.equal(rendered.includes('<img'), false, 'event keys are escaped');
  assert.ok(rendered.includes('&lt;img'));
  assert.ok(rendered.includes('UNKNOWN_REVIEW'));
});

test('INC-07: owner email actions send the exact RPC arguments and confirmations', () => {
  const { context, document, calls } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture(),
      previewEmailDispatch: {
        success: true, mode: 'TEST', run_date: '2026-12-06', recipients: 1,
        items: [{
          event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL',
          notice_type: 'OVERDUE_RENT',
          recipient_masked: 'te***@example.test',
          amount_snapshot_cents: 45000,
          payload_digest: 'digest-from-preview',
        }],
      },
      sendTestEmail: { success: true, outcome: 'ACCEPTED_BY_GOOGLE',
        tester_masked: 'te***@example.test', delivery_note: 'Accepted by Google.' },
      runTestEmailDispatch: { success: true, counts: { sent: 1 },
        delivery_note: 'ACCEPTED means accepted by Google.' },
      retryFailedEmailEvent: { success: true, outcome: 'ACCEPTED_BY_GOOGLE',
        delivery_note: 'Accepted by Google.' },
      resolveUnknownEmailEvent: { success: true, resolution: 'CONFIRMED_SENT' },
    },
  });
  context.showPage('notifications');

  document.getElementById('nt-test-notice-type').value = 'OVERDUE_RENT';
  document.getElementById('nt-test-confirm').value = 'SEND TEST EMAIL';
  context.sendTestEmailAction();

  document.getElementById('nt-test-date').value = '2026-12-06';
  document.getElementById('nt-test-dispatch-max').value = '2';
  document.getElementById('nt-test-dispatch-confirm').value = 'RUN TEST DISPATCH';
  context.runTestDispatchAction();

  document.getElementById('nt-retry-event-key').value = 'OVERDUE_RENT|T-001|2026-12|EMAIL';
  document.getElementById('nt-retry-digest').value = 'digest';
  document.getElementById('nt-retry-reason').value = 'owner review';
  document.getElementById('nt-retry-confirm').value = 'RETRY FAILED EMAIL';
  context.retryFailedEmailAction();

  document.getElementById('nt-resolve-event-key').value = 'OVERDUE_RENT|T-001|2026-12|EMAIL';
  document.getElementById('nt-resolve-resolution').value = 'CONFIRMED_SENT';
  document.getElementById('nt-resolve-evidence').value = 'checked Gmail Sent';
  document.getElementById('nt-resolve-reason').value = 'owner review';
  document.getElementById('nt-resolve-confirm').value = 'RESOLVE UNKNOWN EMAIL';
  context.resolveUnknownEmailAction();

  context.previewEmailPlan();

  const byMethod = method => calls.filter(call => call.method === method);
  assert.deepEqual(JSON.parse(JSON.stringify(byMethod('sendTestEmail')[0].args)),
    ['OVERDUE_RENT', 'SEND TEST EMAIL']);
  assert.deepEqual(JSON.parse(JSON.stringify(byMethod('runTestEmailDispatch')[0].args)),
    ['2026-12-06', '2', 'RUN TEST DISPATCH']);
  assert.deepEqual(JSON.parse(JSON.stringify(byMethod('retryFailedEmailEvent')[0].args)),
    ['OVERDUE_RENT|T-001|2026-12|EMAIL', 'digest', 'owner review', 'RETRY FAILED EMAIL']);
  assert.deepEqual(JSON.parse(JSON.stringify(byMethod('resolveUnknownEmailEvent')[0].args)),
    ['OVERDUE_RENT|T-001|2026-12|EMAIL', 'CONFIRMED_SENT', 'checked Gmail Sent',
      'owner review', 'RESOLVE UNKNOWN EMAIL']);
  assert.equal(byMethod('previewEmailDispatch').length, 1);
  const planBody = document.getElementById('nt-email-plan-body');
  assert.equal(planBody.children.length, 1);
  assert.ok(planBody.children[0].innerHTML.includes('digest-from-preview'));
});

function smsDeliveryFixture(overrides = {}) {
  return {
    success: true,
    mode: 'LIVE',
    health: {
      mode: 'LIVE', enabled: true, killSwitch: false, killSwitchInvalid: false,
      brandClass: 'SOLE_PROPRIETOR', brandClassVerified: true,
      consentSync: 'NOT_CONFIGURED', caps: {},
    },
    status_sync: { ok: true, max: 100, days: 7 },
    counts: { ACCEPTED: 1, FAILED: 1 },
    rows: [{
      event_key: 'UPCOMING_RENT|T-001|2026-12|SMS',
      notice_type: 'UPCOMING_RENT',
      recipient_masked: '***0101',
      status: 'ACCEPTED',
      provider_id: 'SM***eeee',
      error_code: '',
      updated_at: '2026-11-25T09:00:00-05:00',
    }],
    runs: [],
    exceptions: [{
      event_key: 'UPCOMING_RENT|T-002|2026-12|SMS',
      notice_type: 'UPCOMING_RENT',
      recipient_masked: '***0102',
      status: 'FAILED',
      error_code: 'TWILIO_INVALID_RECIPIENT',
      updated_at: '2026-11-25T09:01:00-05:00',
    }],
    scheduler_installed: false,
    ...overrides,
  };
}

test('INC-08 PR-C: the SMS panel renders health, masked events and exceptions', () => {
  const { context, document, calls } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture(),
      getSmsDeliveryStatus: smsDeliveryFixture(),
      pollSmsDeliveryStatus: { success: true, checked: 1, updated: 1, suppressed: 0 },
    },
  });

  context.showPage('notifications');
  assert.equal(document.getElementById('nt-sms-badge').textContent, 'LIVE');
  assert.equal(document.getElementById('nt-sms-kill-banner').style.display, 'none');
  const summary = document.getElementById('nt-sms-summary').innerHTML;
  assert.ok(summary.includes('Kill switch'));
  assert.ok(summary.includes('7 days'));
  assert.ok(summary.includes('Not installed'));

  const rows = document.getElementById('nt-sms-row-body');
  assert.equal(rows.children.length, 1);
  assert.ok(rows.children[0].innerHTML.includes('SM***eeee'));
  assert.ok(rows.children[0].innerHTML.includes('***0101'));
  assert.equal(rows.children[0].innerHTML.includes('+1478'), false);

  const exceptions = document.getElementById('nt-sms-exception-body');
  assert.equal(exceptions.children.length, 1);
  assert.ok(exceptions.children[0].innerHTML.includes('TWILIO_INVALID_RECIPIENT'));

  context.pollSmsStatuses();
  const pollCalls = calls.filter(call => call.method === 'pollSmsDeliveryStatus');
  assert.equal(pollCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(pollCalls[0].args)), [100]);
});

test('INC-08 PR-C: the SMS kill-switch banner is shown from health', () => {
  const { context, document } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture(),
      getSmsDeliveryStatus: smsDeliveryFixture({
        health: { ...smsDeliveryFixture().health, killSwitch: true },
      }),
    },
  });

  context.showPage('notifications');
  assert.equal(document.getElementById('nt-sms-kill-banner').style.display, 'block');
});
