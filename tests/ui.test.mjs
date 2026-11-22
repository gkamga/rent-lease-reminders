import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { root } from './helpers/apps-script.mjs';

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
