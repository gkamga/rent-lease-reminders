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
    outstanding: {
      total_known_unpaid_cents: 394000,
      total_due_cents: 394000,
      current_period_cents: 244000,
      prior_rent_fee_cents: 150000,
      starting_balance_cents: 0,
      starting_balance_tenant_count: 0,
      current_opening_cents: 0,
    },
    reminders: {
      next_date: '2026-11-25', notice_types: ['UPCOMING_RENT'], days_until: 3,
      within_90_days: true, evidence_status: 'NOT_RECORDED',
      recorded_run_status: '', horizon_days: 366,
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
      expiring_lease_count: 1,
      tenant_count: 3,
      active_tenant_count: 2,
      tenants_with_balance_count: 3,
      tenants_paid_in_full_count: 0,
      readiness_status: 'OPEN',
      readiness_stored_status: 'OPEN',
      readiness_review_required: false,
      readiness_revision: 12,
    },
    primaryMetrics: {
      total_outstanding_rent_cents: 394000,
      late_tenants: 2,
      vacant_units: 1,
      expiring_leases: 1,
      active_properties: 3,
      active_tenants: 2,
      total_monthly_rent_cents: 444000,
      monthly_tenant_rent_cents: 444000,
      tenant_rent_missing_count: 0,
    },
    outstanding_rent_status: {
      status: 'CURRENT', needs_update: false,
      recorded_count: 2, current_count: 2, paid_count: 0,
      stale_count: 0, invalid_count: 0, missing_count: 0, message: '',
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
      within_window_count: 1,
      leases: [{
        lease_id: 'L-002', tenant_id: 'T-002', tenant_name: 'Beta Tenant',
        property: 'Test Property', unit: 'Unit-2', end_date: '2026-12-20',
        days_remaining: 28, renewal_status: 'PENDING',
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
      setAttribute() {},
      removeAttribute() {},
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

test('settings reports full version and renders audit times defensively', () => {
  const { context, calls, document } = loadUi({
    responses: {
      getAuditLog: [
        { at: undefined, action: 'TENANT_UPDATED', entity_type: 'TENANT', entity_id: 'T-001' },
        { at: 'not-a-date', action: 'TENANT_CREATED', entity_type: 'TENANT', entity_id: 'T-002' },
        { at: '11/20/2026, 12:00 PM', action: 'LEASE_UPDATED', entity_type: 'LEASE', entity_id: 'L-001' },
      ],
    },
  });

  assert.doesNotThrow(() => context.openSettings());
  assert.equal(document.getElementById('settings-modal').style.display, 'flex');
  assert.equal(document.getElementById('settings-version').textContent, '0.0.0-inc02');
  assert.equal(document.getElementById('settings-env').textContent, 'DEV');
  assert.ok(calls.some(call => call.method === 'getAuditLog'));

  const tbody = document.getElementById('audit-body');
  assert.equal(tbody.children.length, 3);
  // The newest entry is rendered first, so the array is reversed here.
  assert.ok(tbody.children[0].innerHTML.includes('11/20/2026, 12:00 PM'));
  assert.ok(tbody.children[1].innerHTML.includes('—'), 'invalid time uses the placeholder');
  assert.ok(tbody.children[2].innerHTML.includes('—'), 'missing time uses the placeholder');
});

test('the primary navigation has the simplified tabs plus the INC-12 reporting tabs', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  const navStart = html.indexOf('<nav aria-label="Primary">');
  const navEnd = html.indexOf('</nav>', navStart);
  const nav = html.slice(navStart, navEnd);
  const pages = [...nav.matchAll(/data-page="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(pages, ['dashboard', 'tenants', 'outstanding', 'notifications', 'ledger', 'notification-history']);
  for (const label of ['Dashboard', 'Tenants &amp; Properties', 'Outstanding Rent', 'Reminders', 'Ledger', 'Notifications']) {
    assert.ok(nav.includes(label), `nav label present: ${label}`);
  }
  for (const legacy of ['Rent &amp; Payments', 'Fees &amp; Recon', 'System']) {
    assert.equal(nav.includes(legacy), false, `legacy nav entry removed: ${legacy}`);
  }
  assert.ok(html.includes('onclick="openSettings()"'), 'Settings is a discreet header control');
  assert.ok(html.includes('id="env-indicator"'), 'header shows an environment indicator');
  assert.equal(html.includes('Version <?= health.version ?>'), false,
    'the primary header no longer shows the technical version');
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

test('Tenants & Properties combines tenant, unit and lease management on one screen', () => {
  const { context, document, calls } = loadUi({
    responses: {
      listTenants: { tenants: [
        { ...sampleTenants[0], property: 'Test Property', address_1: '100 Demo Street',
          unit: 'Unit-1', occupancy: 'OCCUPIED', leaseCount: 1 },
        { ...sampleTenants[2], property: 'Test Property', address_1: '100 Demo Street',
          unit: 'Unit-2', occupancy: 'VACANT', leaseCount: 1 },
      ] },
    },
  });

  context.showPage('tenants');
  const rows = document.getElementById('tenant-table-body').children
    .map(row => row.innerHTML).join(' ');
  assert.ok(rows.includes('100 Demo Street'), 'the unit address is visible');
  assert.ok(rows.includes('Unit-1'));
  assert.ok(rows.includes('Occupied'));
  assert.ok(rows.includes('Vacant unit'));
  assert.ok(document.getElementById('tenant-occupancy-summary').textContent
    .includes('1 occupied · 1 vacant'));

  context.showPropertiesView('leases');
  assert.equal(document.getElementById('props-tenant-view').style.display, 'none');
  assert.equal(document.getElementById('props-lease-view').style.display, 'block');
  assert.ok(calls.some(call => call.method === 'listLeases'));

  context.showPropertiesView('tenants');
  assert.equal(document.getElementById('props-tenant-view').style.display, 'block');
  assert.equal(document.getElementById('props-lease-view').style.display, 'none');
});

// =====================================================================
// Simplified MVP: shared money helpers
// =====================================================================

test('INC-05: dashboard money uses integer cents with thousands separators', () => {
  const { context } = loadUi();
  assert.equal(context.formatDashboardMoney(1087000), '$10,870.00');
  assert.equal(context.formatDashboardMoney(0), '$0.00');
  assert.equal(context.formatDashboardMoney(5), '$0.05');
  assert.equal(context.formatDashboardMoney(-120000), '-$1,200.00');
});

test('outstanding-rent dollars convert to integer cents without drift', () => {
  const { context } = loadUi();
  assert.equal(context.parseDollarsToCents('1100.00'), 110000);
  assert.equal(context.parseDollarsToCents('400.01'), 40001);
  assert.equal(context.parseDollarsToCents('0'), 0);
  assert.equal(context.parseDollarsToCents('-5'), null);
  assert.equal(context.parseDollarsToCents('abc'), null);
  assert.equal(context.centsToDollars(40000), '400.00');
  assert.equal(context.centsToDollars(5), '0.05');
});

test('the simplified UI removes legacy accounting screens but keeps backend RPCs', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  for (const marker of [
    'data-page="rent"', 'data-page="fees"', 'data-page="health"',
    'id="page-rent"', 'id="page-fees"', 'id="page-health"',
    'id="payment-modal"', 'id="account-modal"',
    'generateRentCharges', 'generateNextMonthCharges', 'recordPayment',
    'reconcilePayment', 'reversePayment', 'replacePayment',
    'generateLateFeeCandidates', 'approveLateFee', 'markPeriodReady',
    'placeHold', 'clearHold', 'getOutstandingBalances',
  ]) {
    assert.equal(html.includes(marker), false,
      `the simplified UI must not expose legacy marker ${marker}`);
  }
  // The accounting services remain in the backend; only the screens are gone.
  const code = readFileSync(`${root}src/Code.gs`, 'utf8');
  for (const rpc of [
    'function recordPayment', 'function reconcilePayment',
    'function generateLateFeeCandidates', 'function markPeriodReady',
  ]) {
    assert.ok(code.includes(rpc), `backend RPC still present: ${rpc}`);
  }
});

test('INC-05: the dashboard is the landing page and renders the landlord-facing summaries', () => {
  const { context, document, calls } = loadUi({
    responses: { getDashboard: dashboardFixture() },
  });

  document.getElementById('dash-period').value = '2026-12';
  context.loadDashboard();
  const dashboardCalls = calls.filter(call => call.method === 'getDashboard');
  assert.deepEqual(dashboardCalls[dashboardCalls.length - 1].args, ['2026-12']);

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.equal((kpis.match(/summary-tile/g) || []).length, 8,
    'the dashboard shows the eight landlord-facing metrics');
  assert.ok(kpis.includes('summary-label">Active properties</div><div class="summary-value">3</div>'));
  assert.ok(kpis.includes('summary-label">Active tenants</div><div class="summary-value">2</div>'));
  assert.ok(kpis.includes('summary-label">Expected monthly rent</div><div class="summary-value">$4,440.00</div>'));
  assert.ok(kpis.includes('summary-label">Expected tenant rent</div><div class="summary-value">$4,440.00</div>'));
  assert.ok(kpis.includes('summary-label">Recorded outstanding rent</div><div class="summary-value">$3,940.00</div>'));
  assert.ok(kpis.includes(
    'summary-label">Tenants with outstanding rent</div><div class="summary-value">2</div>'));
  assert.ok(kpis.includes('summary-label">Vacant units</div><div class="summary-value">1</div>'));
  assert.ok(kpis.includes(
    'summary-label">Leases expiring within 3 months</div><div class="summary-value">1</div>'));
  assert.equal(kpis.includes('Total monthly rent'), false, 'the card is renamed Expected monthly rent');
  assert.equal(kpis.includes('Monthly tenant rent'), false, 'the card is renamed Expected tenant rent');
  assert.equal(kpis.includes('Total outstanding rent'), false, 'the card is renamed Recorded outstanding rent');
  assert.equal(kpis.includes('within 2 months'), false, 'no two-month lease window remains');
  assert.equal(kpis.includes('Late tenants'), false,
    'the landlord-facing label is "Tenants with outstanding rent"');
  assert.equal(kpis.includes('late fees $40.00'), false,
    'the dashboard total never adds late fees');
  for (const technical of [
    'Confirmed unpaid rent, excluding late fees',
    'Within two calendar months',
    'Marked vacant or with no current tenant',
    'Latest recorded;',
    'Positive recorded balances; some need updating',
  ]) {
    assert.equal(kpis.includes(technical), false,
      `metric cards carry no technical description: ${technical}`);
  }
  assert.equal(kpis.includes('Next reminder'), false,
    'the simplified dashboard drops the reminder tile');

  assert.equal(document.getElementById('dash-content').style.display, 'block');
  assert.equal(document.getElementById('dash-loading').style.display, 'none');

  const attention = document.getElementById('dash-exceptions').innerHTML;
  assert.equal(attention.includes('Month review'), false,
    'reconciliation readiness is not a landlord-facing dashboard status');
  assert.equal(attention.includes('not reconciled'), false,
    'unreconciled payment detail is not shown in the simplified dashboard');

  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.equal(html.includes('id="dash-readiness-badge"'), false,
    'reconciliation status is removed from the dashboard');
  assert.equal(html.includes('id="dash-tenant-body"'), false,
    'the dashboard does not render all tenant balances');
  assert.equal(html.includes('id="dash-payment-body"'), false,
    'payment history is no longer a screen');
  assert.equal(html.includes('id="dash-run"'), false,
    'run details live on the Reminders technical panel');
  assert.equal(html.includes('id="dash-quality"'), false,
    'technical data-quality detail is not dumped');
});

test('INC-10: an incomplete monthly rent total is shown as a dash, not a confirmed number', () => {
  const fixture = dashboardFixture({
    primaryMetrics: {
      total_outstanding_rent_cents: 0,
      late_tenants: 0,
      vacant_units: 0,
      expiring_leases: 0,
      active_properties: 3,
      active_tenants: 2,
      total_monthly_rent_cents: 444000,
      monthly_tenant_rent_cents: 444000,
      tenant_rent_missing_count: 0,
      total_rent_missing_count: 1,
      ambiguous_lease_count: 0,
    },
  });
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  context.loadDashboard();

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.ok(kpis.includes(
    'summary-label">Expected monthly rent</div><div class="summary-value">—</div>'),
    'an unreadable Total Rent makes the total unknown, not a confirmed number');
  assert.ok(kpis.includes(
    'summary-label">Expected tenant rent</div><div class="summary-value">$4,440.00</div>'),
    'the tenant total is still known when only Total Rent is unreadable');
  assert.ok(document.getElementById('dash-exceptions').innerHTML
    .includes('unreadable Total Rent'));
});

test('INC-11: the eight metrics use a balanced responsive grid', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.ok(html.includes(
    '.dashboard-summary { grid-template-columns: repeat(4, minmax(0, 1fr)); }'),
  'desktop shows four columns by two rows');
  assert.ok(html.includes('.dashboard-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }'),
    'medium widths fall back to two columns');
  assert.equal(html.includes('minmax(13rem, 1fr)'), false,
    'the auto-fit layout that produced a five/three split is removed');
  assert.ok(html.includes('3 calendar months before expiration'),
    'the Reminders card describes the per-lease three-month reminder');
  assert.equal(html.includes('2 calendar months before expiration'), false,
    'no two-month reminder copy remains');
});

test('INC-11: no zero-count expiring message is shown', () => {
  const base = dashboardFixture();
  const fixture = dashboardFixture({
    primaryMetrics: { ...base.primaryMetrics, expiring_leases: 0 },
    exceptions: base.exceptions.filter(item => item.type !== 'LEASE_EXPIRING'),
  });
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  context.loadDashboard();
  assert.equal(document.getElementById('dash-exceptions').innerHTML
    .includes('expiring within 3 months'), false,
  'no attention item appears when no eligible lease is in the window');
});

test('INC-11: recorded outstanding rent at zero is neutral, not a success indicator', () => {
  const fixture = dashboardFixture({
    primaryMetrics: {
      total_outstanding_rent_cents: 0, late_tenants: 0, vacant_units: 0,
      expiring_leases: 0, active_properties: 3, active_tenants: 2,
      total_monthly_rent_cents: 444000, monthly_tenant_rent_cents: 444000,
      tenant_rent_missing_count: 0, total_rent_missing_count: 0, ambiguous_lease_count: 0,
    },
    outstanding_rent_status: {
      status: 'CURRENT', needs_update: false, recorded_count: 1, current_count: 1,
      paid_count: 1, stale_count: 0, invalid_count: 0, missing_count: 0, message: '',
    },
  });
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  context.loadDashboard();

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.ok(kpis.includes(
    'summary-label">Recorded outstanding rent</div><div class="summary-value">$0.00</div>'),
  'an explicitly recorded zero stays a visible recorded amount');
  assert.equal(kpis.includes(
    'summary-tile good"><div class="summary-label">Recorded outstanding rent'), false,
  'a recorded zero is not styled as collected');
  assert.equal(kpis.includes(
    'summary-tile good"><div class="summary-label">Tenants with outstanding rent'), false,
  'a zero tenant count is not styled as collected');
});

test('INC-11: an all-unreadable balance period shows a dash, mixed periods show the known subtotal', () => {
  const base = dashboardFixture();
  const unknown = dashboardFixture({
    primaryMetrics: {
      ...base.primaryMetrics, total_outstanding_rent_cents: 0, late_tenants: 0,
    },
    outstanding_rent_status: {
      status: 'NEEDS_UPDATE', needs_update: true, recorded_count: 1,
      current_count: 0, paid_count: 0, stale_count: 0, invalid_count: 1, missing_count: 0,
      message: '1 rent balance has an unreadable amount for December 2026. ' +
        'The recorded total is unknown until corrected.',
    },
  });
  const unknownUi = loadUi({ responses: { getDashboard: unknown } });
  unknownUi.context.loadDashboard();
  const unknownKpis = unknownUi.document.getElementById('dash-kpis').innerHTML;
  assert.ok(unknownKpis.includes(
    'summary-label">Recorded outstanding rent</div><div class="summary-value">—</div>'),
  'an unreadable-only period is unknown, not a confirmed zero');
  assert.ok(unknownKpis.includes(
    'summary-label">Tenants with outstanding rent</div><div class="summary-value">—</div>'));
  assert.ok(unknownUi.document.getElementById('dash-exceptions').innerHTML
    .includes('unreadable amount'));

  const mixed = dashboardFixture({
    primaryMetrics: {
      ...base.primaryMetrics, total_outstanding_rent_cents: 50000, late_tenants: 1,
    },
    outstanding_rent_status: {
      status: 'NEEDS_UPDATE', needs_update: true, recorded_count: 2,
      current_count: 0, paid_count: 0, stale_count: 1, invalid_count: 1, missing_count: 0,
      message: '2 rent balances need updating for December 2026. ' +
        'The known recorded subtotal is not confirmed as current.',
    },
  });
  const mixedUi = loadUi({ responses: { getDashboard: mixed } });
  mixedUi.context.loadDashboard();
  const mixedKpis = mixedUi.document.getElementById('dash-kpis').innerHTML;
  assert.ok(mixedKpis.includes(
    'summary-label">Recorded outstanding rent</div><div class="summary-value">$500.00</div>'),
  'a mixed period still shows the known recorded subtotal');
  assert.ok(mixedUi.document.getElementById('dash-exceptions').innerHTML
    .includes('known recorded subtotal is not confirmed'));

  // Mixed valid+invalid whose readable subtotal is zero: it is a known
  // subtotal, not a complete verified total; it stays neutral and is flagged.
  const zeroMixed = dashboardFixture({
    primaryMetrics: {
      ...base.primaryMetrics, total_outstanding_rent_cents: 0, late_tenants: 0,
    },
    outstanding_rent_status: {
      status: 'NEEDS_UPDATE', needs_update: true, recorded_count: 2,
      current_count: 0, paid_count: 1, stale_count: 0, invalid_count: 1, missing_count: 0,
      message: '2 rent balances need updating for December 2026. ' +
        'The known recorded subtotal is not confirmed as current.',
    },
  });
  const zeroMixedUi = loadUi({ responses: { getDashboard: zeroMixed } });
  zeroMixedUi.context.loadDashboard();
  const zeroKpis = zeroMixedUi.document.getElementById('dash-kpis').innerHTML;
  assert.ok(zeroKpis.includes(
    'summary-label">Recorded outstanding rent</div><div class="summary-value">$0.00</div>'));
  assert.equal(zeroKpis.includes(
    'summary-tile good"><div class="summary-label">Recorded outstanding rent'), false,
  'a zero subtotal is never styled as collected');
  assert.ok(zeroMixedUi.document.getElementById('dash-exceptions').innerHTML
    .includes('known recorded subtotal is not confirmed'));
});

test('INC-11: View leases opens the active lease population', () => {
  const { context, document, calls } = loadUi({
    responses: { getDashboard: dashboardFixture() },
  });
  context.navigateDashboard('leases', '2026-12');
  assert.equal(document.getElementById('lease-status-filter').value, 'ACTIVE');
  assert.equal(document.getElementById('lease-tenant-filter').value, '');
  const leaseCalls = calls.filter(call => call.method === 'listLeases');
  assert.ok(leaseCalls.length >= 1);
  const lastArgs = leaseCalls[leaseCalls.length - 1].args;
  assert.equal(lastArgs[0].status, 'ACTIVE', JSON.stringify(lastArgs));
  assert.equal(lastArgs[0].tenantId || '', '',
    'the View leases action reuses the existing active-status filter');
  assert.equal(document.getElementById('lease-expiring-note').style.display, 'none',
    'a non-expiration lease navigation is not narrowed');
});

function leaseRow(overrides = {}) {
  return {
    lease_id: 'L-002', tenant_id: 'T-002', tenant_name: 'Beta Tenant',
    start_date: '2026-01-01', end_date: '2026-12-20', rent_cents: 120000,
    rent_dollars: '$1,200.00', tenant_rent_cents: 120000,
    tenant_rent_dollars: '$1,200.00', late_fee_cents: 0, late_fee_dollars: '$0.00',
    due_day: 1, status: 'ACTIVE', renewal_status: 'PENDING',
    superseded_by_lease_id: '', updated_at_display: '12/01/2026, 9:00 AM',
    ...overrides,
  };
}

test('INC-11: View leases identifies the leases inside the expiration window', () => {
  const other = leaseRow({
    lease_id: 'L-100', tenant_id: 'T-100', tenant_name: 'Other Active Tenant',
    end_date: '2027-06-30',
  });
  const another = leaseRow({
    lease_id: 'L-101', tenant_id: 'T-101', tenant_name: 'Second Active Tenant',
    end_date: '2027-04-30',
  });
  const { context, document, calls } = loadUi({
    responses: {
      getDashboard: dashboardFixture(),
      listLeases: [other, leaseRow(), another],
    },
  });
  context.loadDashboard();

  context.navigateDashboard('leases', '2026-12', 'LEASE_EXPIRING');

  const leaseCalls = calls.filter(call => call.method === 'listLeases');
  const lastArgs = leaseCalls[leaseCalls.length - 1].args;
  assert.equal(lastArgs[0].status, 'ACTIVE');

  const body = document.getElementById('lease-table-body');
  const rendered = body.children.map(row => row.innerHTML).join(' ');
  assert.ok(rendered.includes('L-002'),
    'the lease inside the three-calendar-month window is shown');
  assert.equal(rendered.includes('L-100'), false,
    'an active lease outside the window is not shown');
  assert.equal(rendered.includes('L-101'), false,
    'a second active lease outside the window is not shown');
  assert.equal(document.getElementById('lease-expiring-note').style.display, 'block');
  assert.ok(document.getElementById('lease-expiring-note').innerHTML
    .includes('Showing 1 lease expiring within 3 months.'));

  context.clearLeaseExpiringFilter();
  assert.equal(document.getElementById('lease-expiring-note').style.display, 'none',
    'clearing restores the plain active list');
  assert.equal(document.getElementById('lease-table-body').children.length, 3);
});

test('INC-11: a manual lease filter change drops the expiration narrowing', () => {
  const { context, document } = loadUi({
    responses: {
      getDashboard: dashboardFixture(),
      listLeases: [leaseRow(), leaseRow({ lease_id: 'L-100', end_date: '2027-06-30' })],
    },
  });
  context.loadDashboard();
  context.navigateDashboard('leases', '2026-12', 'LEASE_EXPIRING');
  assert.equal(document.getElementById('lease-table-body').children.length, 1);

  document.getElementById('lease-status-filter').value = '';
  context.onLeaseFilterChange();
  assert.equal(document.getElementById('lease-expiring-note').style.display, 'none');
  assert.equal(document.getElementById('lease-table-body').children.length, 2);
});

test('INC-11: saving a lease drops the stale expiration narrowing', () => {
  const rows = [leaseRow(), leaseRow({ lease_id: 'L-100', end_date: '2027-06-30' })];
  const { context, document } = loadUi({
    responses: {
      getDashboard: dashboardFixture(),
      listLeases: rows,
      getLease: leaseRow(),
      saveLease: { success: true, lease_id: 'L-002', isNew: false },
    },
  });
  context.loadDashboard();
  context.navigateDashboard('leases', '2026-12', 'LEASE_EXPIRING');
  assert.equal(document.getElementById('lease-table-body').children.length, 1);

  // Edit the in-window lease so it may leave the window, then save.
  context.openLeaseForm('L-002');
  document.getElementById('lf-end').value = '2027-08-01';
  context.saveLeaseForm();

  assert.equal(document.getElementById('lease-expiring-note').style.display, 'none',
    'the dashboard id set is not authoritative after a lease edit');
  assert.equal(document.getElementById('lease-table-body').children.length, 2,
    'the full active list is shown after the population may have changed');
});

test('INC-11: the expiring-lease metric and Needs attention show the same count', () => {
  const base = dashboardFixture();
  const leaseExceptions = [1, 2, 3].map(n => ({
    ...base.exceptions[2], lease_id: 'L-010' + n, tenant_id: 'T-010' + n,
  }));
  const fixture = dashboardFixture({
    primaryMetrics: { ...base.primaryMetrics, expiring_leases: 3 },
    exceptions: [base.exceptions[0], ...leaseExceptions],
  });
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  context.loadDashboard();

  assert.ok(document.getElementById('dash-kpis').innerHTML.includes(
    'summary-label">Leases expiring within 3 months</div><div class="summary-value">3</div>'),
  'the metric card shows the eligible population');
  assert.ok(document.getElementById('dash-exceptions').innerHTML
    .includes('3 leases expiring within 3 months.'),
  'Needs attention shows the same count for the same population');
});

test('INC-11: Tenant Rent warnings use correct singular and plural grammar', () => {
  const base = dashboardFixture();
  const one = dashboardFixture({
    primaryMetrics: { ...base.primaryMetrics, tenant_rent_missing_count: 1 },
  });
  const single = loadUi({ responses: { getDashboard: one } });
  single.context.loadDashboard();
  assert.ok(single.document.getElementById('dash-exceptions').innerHTML
    .includes('1 lease is missing a Tenant Rent amount.'));

  const many = dashboardFixture({
    primaryMetrics: { ...base.primaryMetrics, tenant_rent_missing_count: 15 },
  });
  const plural = loadUi({ responses: { getDashboard: many } });
  plural.context.loadDashboard();
  const attention = plural.document.getElementById('dash-exceptions').innerHTML;
  assert.ok(attention.includes('15 leases are missing Tenant Rent amounts.'));
  assert.equal(attention.includes('needs a Tenant Rent amount'), false,
    'the ungrammatical message is removed');
  assert.ok(attention.includes('Review leases'));

  assert.equal(plural.context.dashboardAttentionText('OTHER', 1, ''),
    '1 item needs review.');
  assert.equal(plural.context.dashboardAttentionText('OTHER', 2, ''),
    '2 items need review.');
});

test('INC-05: the dashboard total is the accountant snapshot, independent of charges', () => {
  const fixture = dashboardFixture({
    primaryMetrics: {
      total_outstanding_rent_cents: 1087000,
      late_tenants: 8,
      vacant_units: 0,
      expiring_leases: 0,
      total_properties: 3,
      active_tenants: 2,
    },
  });
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  context.loadDashboard();

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.ok(kpis.includes('$10,870.00'), 'the confirmed total remains visible');
  assert.ok(kpis.includes('Tenants with outstanding rent'), 'the landlord-facing count is shown');
  assert.equal(kpis.includes('Starting balances'), false,
    'starting balances are never presented as current rent');
});

test('INC-05: stale balances show one plain-language needs-updating note', () => {
  const fixture = dashboardFixture({
    outstanding_rent_status: {
      status: 'NEEDS_UPDATE', needs_update: true,
      recorded_count: 2, current_count: 1, paid_count: 0,
      stale_count: 1, invalid_count: 0, missing_count: 0,
      message: '1 rent balance needs updating for December 2026. ' +
        'The total above is not confirmed as current.',
    },
  });
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  context.loadDashboard();

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.equal((kpis.match(/summary-tile/g) || []).length, 8,
    'the needs-updating indication is not an extra metric');
  assert.equal(kpis.includes('1 rent balance needs updating'), false,
    'the freshness warning is not repeated on the metric cards');

  // INC-10: the balance-confirmation warning lives once under Needs attention,
  // with the actionable Update balances control.
  const attention = document.getElementById('dash-exceptions').innerHTML;
  assert.ok(attention.includes('1 rent balance needs updating for December 2026'));
  assert.ok(attention.includes('The total above is not confirmed as current.'));
  assert.ok(attention.includes('Update balances'));
  assert.equal(attention.includes('1 balance(s) need updating'), false,
    'the technical caption is removed');
  assert.equal(attention.includes('Latest recorded;'), false,
    'freshness is not repeated on a metric card');
  assert.equal(attention.includes('Confirmed unpaid rent, excluding late fees'), false,
    'stale amounts are never labelled as confirmed current balances');
  assert.equal((attention.match(/needs updating for/g) || []).length, 1,
    'the freshness warning appears exactly once, under Needs attention');
});

// ---------------------------------------------------------------------------
// Simplified MVP 1.1: accountant outstanding-rent entry
// ---------------------------------------------------------------------------

function outstandingTenant() {
  return {
    tenant_id: 'T-001', name: 'Alpha Tenant', property: 'Test Property',
    property_label: 'Test Property', address_1: '100 Demo Street', unit: 'Unit-1',
    city: 'Warner Robins', state: 'GA', zip: '31088', occupancy: 'OCCUPIED',
    activeLease: { lease_id: 'L-001' },
  };
}

test('outstanding rent page lists tenants with property and unit and saves a balance', () => {
  const { context, calls, document } = loadUi({
    responses: {
      listTenants: { tenants: [outstandingTenant()] },
      listOutstandingRent: { success: true, period: '2026-12', count: 0, snapshots: [], errors: [] },
      saveOutstandingRent: {
        success: true, outstanding_id: 'OST-00001', tenant_id: 'T-001',
        rent_period: '2026-12', amount_cents: 50000, as_of_date: '2026-12-02', errors: [],
      },
    },
  });

  document.getElementById('or-period').value = '2026-12';
  context.loadOutstandingPage();

  const list = calls.filter(call => call.method === 'listOutstandingRent');
  assert.equal(list.length, 1);
  assert.equal(list[0].args[0].period, '2026-12');

  const select = document.getElementById('or-tenant');
  const tenantOption = select.options.find(option => option.value === 'T-001');
  assert.ok(tenantOption, 'the tenant is selectable');
  assert.ok(tenantOption.textContent.includes('Alpha Tenant'));
  assert.ok(tenantOption.textContent.includes('100 Demo Street'),
    'the selector shows the full street address');
  assert.ok(tenantOption.textContent.includes('Unit-1'));

  document.getElementById('or-tenant').value = 'T-001';
  context.onOutstandingTenantChange();
  const tenantContext = document.getElementById('or-tenant-context').textContent;
  assert.ok(tenantContext.includes('100 Demo Street'));
  assert.ok(tenantContext.includes('Unit-1'));
  assert.equal(document.getElementById('or-as-of').value.length, 10);

  document.getElementById('or-amount').value = '500';
  document.getElementById('or-as-of').value = '2026-12-02';
  context.saveOutstandingForm();

  const save = calls.find(call => call.method === 'saveOutstandingRent');
  const payload = save.args[0];
  assert.equal(payload.tenant_id, 'T-001');
  assert.equal(payload.lease_id, 'L-001');
  assert.equal(payload.rent_period, '2026-12');
  assert.equal(payload.amount_cents, 50000);
  assert.equal(payload.as_of_date, '2026-12-02');
  assert.ok(document.getElementById('or-msg').innerHTML.includes('Saved $500.00'));
});

test('outstanding rent page accepts $0 and prefills an existing snapshot for correction', () => {
  const { context, calls, document } = loadUi({
    responses: {
      listTenants: { tenants: [outstandingTenant()] },
      listOutstandingRent: {
        success: true, period: '2026-12', count: 1,
        snapshots: [{
          outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001',
          rent_period: '2026-12', amount_cents: 40000, amount_dollars: '400.00',
          as_of_date: '2026-12-02', entered_by: 'owner@rent-fixture.test',
          updated_at: '2026-12-02T12:00:00-05:00',
        }],
        errors: [],
      },
      saveOutstandingRent: {
        success: true, outstanding_id: 'OST-00001', tenant_id: 'T-001',
        rent_period: '2026-12', amount_cents: 0, as_of_date: '2026-12-03', errors: [],
      },
    },
  });

  document.getElementById('or-period').value = '2026-12';
  context.loadOutstandingPage();
  document.getElementById('or-tenant').value = 'T-001';
  context.onOutstandingTenantChange();

  assert.equal(document.getElementById('or-amount').value, '400.00');
  assert.equal(document.getElementById('or-as-of').value, '2026-12-02');
  assert.ok(document.getElementById('or-tenant-context').textContent.includes('Saving replaces it'));

  document.getElementById('or-amount').value = '0';
  document.getElementById('or-as-of').value = '2026-12-03';
  context.saveOutstandingForm();
  const save = calls.find(call => call.method === 'saveOutstandingRent');
  assert.equal(save.args[0].amount_cents, 0, '$0 records paid-in-full');
});

test('outstanding rent form refuses an empty amount without calling the server', () => {
  const { context, calls, document } = loadUi({
    responses: {
      listTenants: { tenants: [outstandingTenant()] },
      listOutstandingRent: { success: true, period: '2026-12', count: 0, snapshots: [], errors: [] },
    },
  });

  document.getElementById('or-period').value = '2026-12';
  context.loadOutstandingPage();
  document.getElementById('or-tenant').value = 'T-001';
  document.getElementById('or-amount').value = '';

  context.saveOutstandingForm();
  assert.equal(calls.some(call => call.method === 'saveOutstandingRent'), false);
  assert.ok(document.getElementById('or-form-errors').textContent.includes('outstanding rent'));
});

test('outstanding rent form controls stay inside their card at phone widths', () => {
  // Regression: a grid track defaulting to `minmax(auto, 1fr)` takes the
  // select's widest option as its minimum, so the tenant selector, amount and
  // date inputs overflowed the card at 320, 375 and 390px. The tracks must be
  // shrinkable and the controls must fill (not widen) them.
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');

  const grid = cssRule(html, '.form-grid');
  assert.match(grid, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/,
    'form tracks must be allowed to shrink below their content width');

  const group = cssRule(html, '.form-group');
  assert.match(group, /min-width:\s*0/, 'grid items must be allowed to shrink');

  const controls = cssRule(
    html, '.form-group input:not([type="checkbox"]):not([type="radio"]), .form-group select'
  );
  assert.match(controls, /width:\s*100%/, 'controls must fill the shrunken track');
  assert.match(controls, /min-width:\s*0/, 'controls must not force a minimum width');

  const mobileFormGrid = mediaRule(html, 640, '.form-grid');
  assert.match(mobileFormGrid, /grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    'the phone layout must keep shrinkable tracks');
  assert.equal(/(?:^|;)\s*grid-template-columns:\s*1fr\s*;/.test(mobileFormGrid), false,
    'a bare 1fr track reintroduces the overflow');

  for (const id of ['or-tenant', 'or-amount', 'or-as-of']) {
    const wrapper = id === 'or-tenant' ? 'form-group full' : 'form-group';
    assert.ok(
      new RegExp(`<div class="${wrapper}">\\s*<label for="${id}">`).test(html),
      `${id} must stay inside a .${wrapper} wrapper for the shrink rules to apply`
    );
  }
});

/** Return the declarations of the first rule whose selector matches exactly. */
function cssRule(html, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = html.match(new RegExp(`^\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(match, `missing CSS rule for ${selector}`);
  return match[1];
}

/** Return the $selector rule inside the @media (max-width: $width) block. */
function mediaRule(html, width, selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const marker = `@media (max-width: ${width}px) {`;
  let index = html.indexOf(marker);
  while (index !== -1) {
    const block = balancedBlock(html, index + marker.length);
    const match = block.match(new RegExp(`^\\s*${escapedSelector}\\s*\\{([^}]*)\\}`, 'm'));
    if (match) { return match[1]; }
    index = html.indexOf(marker, index + marker.length);
  }
  assert.fail(`missing ${selector} rule in @media (max-width: ${width}px)`);
}

/** Extract a brace-delimited block starting at $start (just past its open brace). */
function balancedBlock(text, start) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') { depth++; }
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) { return text.slice(start, i); }
    }
  }
  assert.fail('unbalanced CSS block');
}

test('INC-05: needs attention shows only actionable simplified issues', () => {
  const base = dashboardFixture();
  const fixture = dashboardFixture({
    exceptions: base.exceptions.concat([
      {
        type: 'MISSING_RENT_CHARGE', severity: 'MEDIUM',
        title: 'No rent charge for L-001',
        detail: 'An active lease has no rent charge', action_page: 'rent',
        lease_id: 'L-001', period: '2026-12',
      },
      {
        type: 'NOTIFICATION_MISSED', severity: 'INFO',
        title: 'Reminder date passed without a preview',
        action_page: 'notifications', period: '2026-12',
      },
    ]),
  });
  const { context, document, calls } = loadUi({ responses: { getDashboard: fixture } });

  const attention = document.getElementById('dash-exceptions').innerHTML;
  assert.ok(attention.includes('1 lease expiring within 3 months.'));
  assert.equal(attention.includes('scheduled reminder date without a recorded preview'), false,
    'NOTIFICATION_MISSED diagnostics stay out of the simplified dashboard (FR-08)');
  assert.equal(attention.includes('not reconciled'), false,
    'unreconciled payments are not a simplified-UI concern');
  assert.equal(attention.includes('dispute hold'), false,
    'fee-workflow holds are not surfaced on the dashboard');
  assert.equal(attention.includes('rent charges'), false,
    'charge-generation warnings are not surfaced');
  assert.equal(attention.includes('Review fees'), false,
    'no link to the removed fees screen');
  assert.ok(attention.includes('View leases'));
  assert.equal(attention.includes('Review reminders'), false,
    'a scheduling preview is no longer a landlord-facing dashboard action (FR-08)');
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.equal(html.includes('id="dash-exception-count"'), false,
    'the non-actionable item counter is removed');

  context.navigateDashboard('leases', '2026-12');
  assert.equal(document.getElementById('props-lease-view').style.display, 'block',
    'the leases view opens inside Tenants & Properties');
  assert.ok(calls.some(call => call.method === 'listLeases'));

  context.navigateDashboard('notifications', '2026-12');
  assert.ok(calls.some(call => call.method === 'getNotificationScheduleStatus'));
});

test('INC-05: an empty dashboard says nothing needs attention', () => {
  const base = dashboardFixture();
  const clean = dashboardFixture({
    exceptions: [], data_quality_warnings: [], holds: [],
    outstanding: {
      ...base.outstanding, starting_balance_cents: 0,
      starting_balance_tenant_count: 0,
    },
  });
  const { context, document } = loadUi({ responses: { getDashboard: clean } });
  context.loadDashboard();
  assert.ok(document.getElementById('dash-exceptions').innerHTML.includes(
    'Nothing needs your attention right now.'));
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
        reason_counts: {
          ELIGIBLE: 1, SMS_NO_CONSENT_OPTOUT_OR_NUMBER: 2, PAID_CURRENT_RENT: 1,
        },
        decisions: [
          {
            event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL', notice_type: 'OVERDUE_RENT',
            tenant_id: 'T-001', tenant_name: 'Alpha Tenant',
            property_unit: 'Test Property · Unit-1', lease_id: 'L-001',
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
            tenant_id: 'T-001', tenant_name: 'Alpha Tenant',
            property_unit: 'Test Property · Unit-1', lease_id: 'L-001',
            rent_period_or_lease_end: '2026-12', channel: 'SMS',
            decision: 'SUPPRESS', reason_code: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
            reason_detail: 'No consent.', recipient: '', recipient_masked: '',
            amount_snapshot_cents: 45000,
            amount_breakdown: {unpaid_rent_cents: 40000, unpaid_fee_cents: 5000, prior_balance_cents: 0},
            template_id: '', template_version: '', subject_preview: '', body_preview: '',
            duplicate_status: 'NONE', hold_ids: [], hold_applied: false, warnings: [],
          },
          {
            event_key: 'OVERDUE_RENT|T-002|2026-12|EMAIL', notice_type: 'OVERDUE_RENT',
            tenant_id: 'T-002', tenant_name: 'Beta Tenant',
            property_unit: 'Test Property · Unit-2', lease_id: 'L-002',
            rent_period_or_lease_end: '2026-12', channel: 'EMAIL',
            decision: 'SUPPRESS', reason_code: 'PAID_CURRENT_RENT',
            reason_detail: 'Current rent is paid.', recipient: '', recipient_masked: '',
            amount_snapshot_cents: 0,
            amount_breakdown: {unpaid_rent_cents: 0, unpaid_fee_cents: 0, prior_balance_cents: 0},
            template_id: '', template_version: '', subject_preview: '', body_preview: '',
            duplicate_status: 'NONE', hold_ids: [], hold_applied: false, warnings: [],
          },
          {
            event_key: 'OVERDUE_RENT|T-002|2026-12|SMS', notice_type: 'OVERDUE_RENT',
            tenant_id: 'T-002', tenant_name: 'Beta Tenant',
            property_unit: 'Test Property · Unit-2', lease_id: 'L-002',
            rent_period_or_lease_end: '2026-12', channel: 'SMS',
            decision: 'SUPPRESS', reason_code: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
            reason_detail: 'Tenant opted out of SMS.', recipient: '', recipient_masked: '',
            amount_snapshot_cents: 0,
            amount_breakdown: {unpaid_rent_cents: 0, unpaid_fee_cents: 0, prior_balance_cents: 0},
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
    next_dates: {
      UPCOMING_RENT: '2026-12-26',
      OVERDUE_RENT: '2026-12-06',
      LEASE_RENEWAL: '2026-11-30',
    },
    latest_run: {
      run_id: 'RUN-20261206-OVERDUE_RENT-DRY', job_name: 'OVERDUE_RENT',
      scheduled_for: '2026-12-06', status: 'DRY_RUN_COMPLETE', mode: 'DRY_RUN',
    },
    workflows: [{notice_type: 'OVERDUE_RENT', due: true, evidence_status: 'NOT_RECORDED'}],
    missed: [], scheduler_configured: false, errors: [],
  };
}

test('Simplified 1.2: the Reminders page is three cards plus recent history', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  const notifStart = html.indexOf('id="page-notifications"');
  const tenantModal = html.indexOf('<!-- ======== Tenant Form Modal');
  assert.ok(notifStart > -1 && tenantModal > notifStart);
  const remindersMarkup = html.slice(notifStart, tenantModal);

  for (const marker of [
    'PREVIEW ONLY — NOTHING IS SENT',
    'id="nt-card-upcoming"', 'id="nt-card-overdue"', 'id="nt-card-renewal"',
    'Preview Reminder',
    'id="nt-date"', 'aria-label="Notification run date"',
    'id="nt-preview"', 'id="nt-schedule-note"',
    'id="nt-recipient-wrap"', 'id="nt-recipient-body"',
    'id="nt-message-select"', 'id="nt-message-preview"',
    'id="nt-review-banner"', 'id="nt-review-note"',
    'This preview sends nothing and changes nothing',
    'id="nt-exclusions"', 'id="nt-history-card"', 'id="nt-history-body"',
  ]) {
    assert.ok(remindersMarkup.includes(marker), `missing reminders marker ${marker}`);
  }
  for (const removed of [
    'id="nt-type-upcoming"', 'id="nt-type-overdue"', 'id="nt-type-renewal"',
    'id="nt-technical"', 'id="nt-record"', 'id="nt-email-card"', 'id="nt-sms-card"',
    'id="nt-filter-type"', 'id="nt-filter-channel"',
    'id="nt-filter-decision"', 'id="nt-filter-reason"',
    'id="nt-decision-body"', 'id="nt-detail"',
  ]) {
    assert.equal(remindersMarkup.includes(removed), false,
      `the landlord-facing reminders page does not expose ${removed}`);
  }

  const settingsStart = html.indexOf('id="settings-modal"');
  assert.ok(settingsStart > -1);
  for (const marker of [
    'Advanced delivery diagnostics and owner tools', 'id="nt-technical"',
    'id="nt-record"', 'id="nt-run-status"', 'id="nt-email-card"',
    'id="nt-delivery-badge"', 'id="nt-kill-banner"', 'id="nt-test-controls"',
    'id="nt-recovery-controls"', 'id="nt-email-exception-body"',
    'id="nt-email-plan-body"', 'ACCEPTED means accepted by Google',
    'id="nt-sms-card"', 'id="nt-poll-sms"',
  ]) {
    assert.ok(html.indexOf(marker) > settingsStart,
      `advanced control ${marker} lives in Settings`);
  }
  // INC-10 (FR-02): landlord-facing late-fee policy management is removed from
  // Settings; the single Late Fee Amount is configured on the lease.
  for (const removed of [
    'id="late-fees-section"', 'id="lf-policy-save"', 'id="late-fee-list"',
    'id="lf-policy-scope"', 'id="lf-policy-type"', 'id="lf-policy-amount"',
  ]) {
    assert.equal(html.includes(removed), false,
      `late-fee policy control ${removed} is removed`);
  }

  const start = html.indexOf('// Notifications (INC-06 dry run; simplified preview flow)');
  const end = html.indexOf('// Utility');
  assert.ok(start > -1 && end > start, 'notification script block must be identifiable');
  const script = html.slice(start, end);
  assert.ok(script.includes("serverCall('previewNotifications'"));
  assert.ok(script.includes("serverCall('runNotificationDryRun'"));
  assert.ok(script.includes("serverCall('getNotificationScheduleStatus'"));
  assert.ok(script.includes("serverCall('getRecentReminders'"));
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

test('INC-06: preview follows the selected schedule and explains exclusions', () => {
  const { context, document, calls } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      previewNotifications: notificationFixture(),
    },
  });

  context.showPage('notifications');
  assert.equal(document.getElementById('nt-date').value, '2026-12-26',
    'the default upcoming-rent preview uses its scheduled date');
  assert.ok(document.getElementById('nt-schedule-note').textContent.includes(
    'Upcoming rent is scheduled for Dec 26, 2026'));

  context.selectNotificationType('OVERDUE_RENT');
  assert.equal(document.getElementById('nt-date').value, '2026-12-06');
  context.previewNotificationDryRun();

  const previewCalls = calls.filter(call => call.method === 'previewNotifications');
  assert.equal(previewCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(previewCalls[0].args)), ['2026-12-06',
    {types: ['OVERDUE_RENT']}]);

  const summary = document.getElementById('nt-summary').innerHTML;
  assert.ok(summary.includes('Reminder'));
  assert.ok(summary.includes('Overdue rent'));
  assert.ok(summary.includes('Preview date'));
  assert.ok(summary.includes('Dec 6, 2026'));
  assert.ok(summary.includes('Email ready'));
  assert.ok(summary.includes('SMS ready'));
  assert.ok(summary.includes('Tenants excluded'));
  assert.ok(document.getElementById('nt-content').style.display, 'content is visible');

  const body = document.getElementById('nt-recipient-body');
  assert.equal(body.children.length, 1,
    'only eligible recipients occupy the main table');
  const rows = body.children.map(row => row.innerHTML).join(' ');
  assert.ok(rows.includes('Test Property · Unit-1'), 'property and unit are shown');
  assert.ok(rows.includes('Alpha Tenant'));
  assert.ok(rows.includes('Ready'), 'the eligible email channel is shown');
  assert.ok(rows.includes('SMS permission not confirmed'),
    'SMS eligibility is shown beside the eligible email');
  assert.equal(rows.includes('No outstanding balance'),
    false, 'excluded tenants are not listed in the main table');

  const exclusions = document.getElementById('nt-exclusions');
  assert.equal(exclusions.style.display, 'block', 'exclusions are available but collapsed');
  const exclusionList = document.getElementById('nt-exclusion-list').innerHTML;
  assert.ok(exclusionList.includes('No outstanding balance'),
    'paid rent is explained plainly');
  assert.ok(exclusionList.includes('Tenant opted out'), 'an opt-out is explained plainly');
  assert.equal(exclusionList.includes('SMS_NO_CONSENT_OPTOUT_OR_NUMBER'), false,
    'raw reason codes are not the landlord-facing explanation');
  assert.ok(document.getElementById('nt-exclusion-summary').textContent
    .includes('not included'));
  assert.equal(document.getElementById('nt-exclusions').tagName, undefined,
    'the exclusion container is a collapsible details element in the markup');
  assert.ok(readFileSync(`${root}src/ui/Index.html`, 'utf8')
    .includes('<details class="exclusion-panel" id="nt-exclusions"'));
  assert.ok(document.getElementById('nt-readiness').innerHTML.includes(
    'PREVIEW ONLY — NOTHING IS SENT'));

  const select = document.getElementById('nt-message-select');
  assert.ok(select.innerHTML.includes('Alpha Tenant · Email'),
    'only an eligible decision is offered for message preview');
  const message = document.getElementById('nt-message-preview').innerHTML;
  assert.ok(message.includes('Balance'), 'actual subject from the preview');
  assert.ok(message.includes('Body'), 'actual body from the preview');
  assert.ok(message.includes('te***@rent-fixture.test'), 'masked recipient');
  assert.ok(message.includes('$450.00'), 'amount snapshot');

  const review = document.getElementById('nt-review-banner').textContent;
  assert.ok(review.includes('Email: Disabled'));
  assert.ok(review.includes('SMS: Disabled'));
  assert.ok(review.includes('No message is sent'));
  assert.ok(document.getElementById('nt-run-status').textContent.includes(
    'Last recorded run: OVERDUE_RENT on Dec 6, 2026 · DRY_RUN_COMPLETE'));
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
  context.selectNotificationType('OVERDUE_RENT');
  context.recordNotificationDryRun();

  const recordCalls = calls.filter(call => call.method === 'runNotificationDryRun');
  assert.equal(recordCalls.length, 1);
  const evidence = document.getElementById('nt-last-run').innerHTML;
  assert.ok(evidence.includes('RunLog and AuditLog were written'));
  assert.ok(evidence.includes('no message was sent'));
  assert.ok(evidence.includes('RUN-20261206-OVERDUE_RENT-DRY'));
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

test('INC-06: the advanced diagnostics show the latest recorded run', () => {
  const { context, document } = loadUi({
    responses: { getNotificationScheduleStatus: notificationStatusFixture() },
  });
  context.showPage('notifications');
  assert.equal(document.getElementById('nt-run-status').textContent,
    'Last recorded run: OVERDUE_RENT on Dec 6, 2026 · DRY_RUN_COMPLETE');

  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.equal(html.includes('id="dash-run"'), false,
    'execution details moved off the landlord dashboard');
  assert.ok(html.indexOf('id="nt-technical"') > html.indexOf('id="settings-modal"'),
    'technical delivery details live in Settings, not the Reminders page');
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
  testUi.context.openSettings();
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
  liveUi.context.openSettings();
  assert.equal(liveUi.document.getElementById('nt-test-controls').style.display, 'none');
  assert.equal(liveUi.document.getElementById('nt-recovery-controls').style.display, 'block');

  const killed = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      getEmailDeliveryStatus: emailDeliveryFixture({ mode: 'LIVE', kill_switch: true }),
    },
  });
  killed.context.openSettings();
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
  context.openSettings();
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
  context.openSettings();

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

  context.openSettings();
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

  context.openSettings();
  assert.equal(document.getElementById('nt-sms-kill-banner').style.display, 'block');
});

test('Simplified 1.2: reminder cards show the schedule and drive the preview date', () => {
  const { context, document } = loadUi({
    responses: { getNotificationScheduleStatus: notificationStatusFixture() },
  });
  context.showPage('notifications');

  assert.ok(document.getElementById('nt-card-status-upcoming').textContent
    .includes('Dec 26, 2026'));
  assert.ok(document.getElementById('nt-card-status-overdue').textContent
    .includes('Dec 6, 2026'));

  context.selectNotificationType('OVERDUE_RENT');
  assert.equal(context.state.reminderType, 'OVERDUE_RENT');
  assert.equal(document.getElementById('nt-date').value, '2026-12-06');
  assert.ok(document.getElementById('nt-schedule-note').textContent
    .includes('Overdue rent is scheduled for Dec 6, 2026'));
  assert.ok(document.getElementById('nt-card-status-renewal').textContent
    .includes('Nov 30, 2026'));
});

test('Simplified 1.2: recent reminders history shows recorded sends and the latest run', () => {
  const { context, document } = loadUi({
    responses: {
      getRecentReminders: {
        success: true,
        events: [
          { event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL', notice_type: 'OVERDUE_RENT',
            channel: 'EMAIL', tenant_id: 'T-001', tenant_name: 'Alpha Tenant',
            status: 'ACCEPTED', at: '2026-12-06T12:00:00Z' },
          { event_key: 'LEASE_RENEWAL|L-001|2027-01-20|SMS', notice_type: 'LEASE_RENEWAL',
            channel: 'SMS', tenant_id: 'T-001', tenant_name: 'Alpha Tenant',
            status: 'FAILED', error_code: 'SMS_PROVIDER_REJECTED',
            at: '2026-11-20T12:00:00Z' },
        ],
        runs: [{
          run_id: 'RUN-20261206-OVERDUE_RENT', job_name: 'OVERDUE_RENT',
          scheduled_for: '2026-12-06', status: 'DRY_RUN_COMPLETE',
          eligible_count: 3, sent_count: 0, held_count: 2, failed_count: 0,
        }],
      },
    },
  });
  context.showPage('notifications');

  const body = document.getElementById('nt-history-body');
  assert.equal(body.children.length, 2);
  const rendered = body.children.map(row => row.innerHTML).join(' ');
  assert.ok(rendered.includes('Alpha Tenant'));
  assert.ok(rendered.includes('Accepted'));
  assert.ok(rendered.includes('Failed'));
  assert.ok(rendered.includes('sms provider rejected'),
    'a failed send explains why in plain language');
  assert.equal(rendered.includes('2026-12-06T12:00:00Z'), false,
    'timestamps are formatted, not dumped');
  const runs = document.getElementById('nt-history-runs').textContent;
  assert.ok(runs.includes('eligible 3'));
  assert.ok(runs.includes('held 2'));
});

test('INC-10: the lease form saves Total Rent, Tenant Rent and a fixed Late Fee Amount', () => {
  const { context, document, calls } = loadUi({
    responses: {
      saveLease: { success: true, lease_id: 'L-001', isNew: true },
      listLeases: [],
    },
  });
  context.openLeaseForm(null);
  document.getElementById('lf-tenant').value = 'T-001';
  document.getElementById('lf-start').value = '2026-01-01';
  document.getElementById('lf-end').value = '2027-01-31';
  document.getElementById('lf-rent').value = '180000';
  document.getElementById('lf-tenant-rent').value = '45000';
  document.getElementById('lf-late-fee').value = '50.00';
  document.getElementById('lf-dueday').value = '1';
  document.getElementById('lf-status').value = 'ACTIVE';
  document.getElementById('lf-renewal').value = '';
  context.saveLeaseForm();

  const saved = calls.filter(call => call.method === 'saveLease').pop();
  assert.ok(saved, 'the lease form submits saveLease');
  assert.equal(saved.args[0].rent_cents, '180000');
  assert.equal(saved.args[0].tenant_rent_cents, '45000');
  assert.equal(saved.args[0].late_fee_cents, '5000', 'the dollar field is submitted in cents');

  document.getElementById('lf-tenant-rent').value = '180001';
  context.saveLeaseForm();
  assert.ok(document.getElementById('lease-form-errors').textContent.includes('cannot exceed Total Rent'),
    'Tenant Rent may not exceed Total Rent');
  assert.equal(calls.filter(call => call.method === 'saveLease').length, 1,
    'an invalid lease is never submitted');

  document.getElementById('lf-tenant-rent').value = '';
  context.saveLeaseForm();
  assert.ok(document.getElementById('lease-form-errors').textContent.includes('Tenant Rent must be'),
    'a missing Tenant Rent is never defaulted to Total Rent');

  document.getElementById('lf-tenant-rent').value = '45000.5';
  context.saveLeaseForm();
  assert.ok(document.getElementById('lease-form-errors').textContent.includes('whole number'),
    'fractional cents are rejected rather than truncated');
  assert.equal(calls.filter(call => call.method === 'saveLease').length, 1,
    'a fractional amount is never submitted');
});

test('INC-10: the Tenants page has exactly two rent columns, read from the applicable lease', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  const tableStart = html.indexOf('id="tenant-table-wrap"');
  const tableEnd = html.indexOf('</table>', tableStart);
  const tenantTable = html.slice(tableStart, tableEnd);
  const rentHeaders = [...tenantTable.matchAll(/<th>([^<]*Rent[^<]*)<\/th>/g)].map(m => m[1]);
  assert.deepEqual(rentHeaders, ['Total Rent', 'Tenant Rent'],
    'exactly two rent columns on the Tenants page');

  const { context, document } = loadUi({
    responses: {
      listTenants: {
        tenants: [{
          tenant_id: 'T-001', name: 'Alpha Tenant', property_label: 'P', unit: 'U',
          email: '', phone_e164: '', leaseCount: 1, active: true,
          sms_opt_out: false, sms_consent: false, occupancy: 'OCCUPIED',
          applicable_lease_id: 'L-001', applicable_lease_ambiguous: false,
          rent_cents: 180000, tenant_rent_cents: 45000,
          rent_dollars: '$1800.00', tenant_rent_dollars: '$450.00',
        }],
      },
    },
  });
  context.loadTenants();
  const row = document.getElementById('tenant-table-body').children[0];
  assert.ok(row.innerHTML.includes('$1800.00'), 'Total Rent is shown');
  assert.ok(row.innerHTML.includes('$450.00'), 'Tenant Rent is shown');
});

test('INC-10: the tenant form enters rent and submits it to the applicable lease', () => {
  const { context, document, calls } = loadUi({
    responses: {
      listProperties: [{ property_id: 'P1', property_label: 'Property One', active: true }],
      getTenant: {
        tenant_id: 'T-001', name: 'Alpha Tenant', property_id: 'P1',
        email: '', phone_e164: '', unit: 'Unit-1', city: '', state: '', zip: '',
        active: true, preferred_channel: '', occupancy: 'OCCUPIED', email_allowed: true,
        applicable_lease_id: 'L-001', applicable_lease_ambiguous: false,
        rent_cents: 180000, tenant_rent_cents: 45000,
      },
      saveTenant: { success: true, tenant_id: 'T-001', isNew: false, rent_updated: true },
    },
  });

  context.openTenantForm('T-001');
  assert.equal(document.getElementById('tf-rent-total').value, '180000');
  assert.equal(document.getElementById('tf-rent-tenant').value, '45000');
  assert.equal(document.getElementById('tf-rent-total').disabled, false,
    'rent entry is available without opening the Leases page');
  assert.ok(document.getElementById('tf-rent-note').textContent.includes('L-001'),
    'the note names the authoritative lease');

  document.getElementById('tf-rent-total').value = '180000';
  document.getElementById('tf-rent-tenant').value = '60000.5';
  context.saveTenantForm();
  assert.ok(document.getElementById('tenant-form-errors').textContent.includes('whole number of cents'),
    'fractional cents are rejected rather than truncated');
  assert.equal(calls.filter(call => call.method === 'saveTenant').length, 0,
    'a fractional amount is never submitted');

  document.getElementById('tf-rent-tenant').value = '60000';
  context.saveTenantForm();
  const saved = calls.filter(call => call.method === 'saveTenant').pop();
  assert.ok(saved, 'the tenant form submits saveTenant');
  assert.equal(saved.args[0].rent_cents, '180000');
  assert.equal(saved.args[0].tenant_rent_cents, '60000',
    'rent is submitted to the server, which writes the lease');
});

test('INC-10: an ambiguous applicable lease disables tenant rent entry', () => {
  const { context, document } = loadUi({
    responses: {
      listProperties: [{ property_id: 'P1', property_label: 'Property One', active: true }],
      getTenant: {
        tenant_id: 'T-001', name: 'Alpha Tenant', property_id: 'P1',
        email: '', phone_e164: '', unit: 'Unit-1', city: '', state: '', zip: '',
        active: true, preferred_channel: '', occupancy: 'OCCUPIED', email_allowed: true,
        applicable_lease_id: '', applicable_lease_ambiguous: true,
        rent_cents: null, tenant_rent_cents: null,
      },
    },
  });

  context.openTenantForm('T-001');
  assert.equal(document.getElementById('tf-rent-total').disabled, true);
  assert.equal(document.getElementById('tf-rent-tenant').disabled, true);
  assert.ok(document.getElementById('tf-rent-note').textContent
    .includes('More than one applicable lease'));
});

test('INC-10: an unconfigured Late Fee Amount is flagged and stays rent-only', () => {
  const fixture = notificationFixture();
  fixture.workflows.OVERDUE_RENT.warnings = [{
    type: 'LATE_FEE_NOT_CONFIGURED',
    detail: 'Lease L-001 has no configured Late Fee Amount; the overdue reminder is rent-only.',
  }];
  const { context, document } = loadUi({
    responses: {
      getNotificationScheduleStatus: notificationStatusFixture(),
      previewNotifications: fixture,
    },
  });
  context.showPage('notifications');
  context.selectNotificationType('OVERDUE_RENT');
  context.previewNotificationDryRun();

  const readiness = document.getElementById('nt-readiness').innerHTML;
  assert.ok(readiness.includes('no configured Late Fee Amount'));
  assert.ok(readiness.includes('Set the Late Fee Amount on each lease'));
});

// =====================================================================
// INC-09: property management, Last Updated, and FR-08 dashboard
// =====================================================================

test('INC-09: the property view lists properties and saves a new one', () => {
  const { context, document, calls } = loadUi({
    responses: {
      listProperties: [
        {
          property_id: 'PROP-WR-01', property_label: 'DEMO WR Property 01',
          address_1: '1 Main St', unit: 'Apt 1', city: 'Warner Robins',
          state: 'GA', zip: '31088', active: true,
          updated_at_display: '11/20/2026, 12:00 PM',
        },
      ],
      saveProperty: {
        success: true, property_id: 'PROP-MAC-01', isNew: true, unchanged: false, errors: [],
      },
    },
  });

  context.showPropertiesView('properties');
  assert.equal(document.getElementById('props-property-view').style.display, 'block');
  assert.ok(calls.some(call => call.method === 'listProperties'), 'property view loads properties');

  const rows = document.getElementById('property-table-body').children;
  assert.ok(rows.length >= 1);
  assert.ok(rows[0].innerHTML.includes('DEMO WR Property 01'));
  assert.ok(rows[0].innerHTML.includes('Apt 1'));

  context.openPropertyForm();
  assert.equal(document.getElementById('property-modal-title').textContent, 'Add Property');
  document.getElementById('pf-label').value = 'New Property';
  document.getElementById('pf-address').value = '10 Peach St';
  document.getElementById('pf-city').value = 'Macon';
  document.getElementById('pf-state').value = 'GA';
  document.getElementById('pf-zip').value = '31201';
  context.savePropertyForm();

  const saveCalls = calls.filter(call => call.method === 'saveProperty');
  assert.equal(saveCalls.length, 1);
  assert.equal(saveCalls[0].args[0].property_label, 'New Property');
  assert.equal(saveCalls[0].args[0].city, 'Macon');
  assert.equal(saveCalls[0].args[0].active, true, 'a new property defaults to active');
});

test('INC-09: tenants and leases tables expose a sortable Last Updated column', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.ok(html.includes('onclick="sortTenantsByUpdated()">Last Updated</th>'));
  assert.ok(html.includes('onclick="sortLeasesByUpdated()">Last Updated</th>'));
});

test('INC-09: the tenant table renders a Last Updated value', () => {
  const { context, document } = loadUi({
    responses: {
      listTenants: {
        tenants: [{
          tenant_id: 'T-001', name: 'Alpha Tenant', property_label: 'P', unit: 'U',
          email: '', phone_e164: '', leaseCount: 0, active: true,
          sms_opt_out: false, sms_consent: false, occupancy: 'OCCUPIED',
          updated_at_display: '11/20/2026, 12:00 PM',
        }],
      },
    },
  });
  context.loadTenants();
  const rows = document.getElementById('tenant-table-body').children;
  assert.ok(rows.length >= 1);
  assert.ok(rows[0].innerHTML.includes('11/20/2026, 12:00 PM'));
});

test('INC-09: a period with no recorded balances is never a confirmed zero', () => {
  const fixture = dashboardFixture({
    primaryMetrics: {
      total_outstanding_rent_cents: 0, late_tenants: 0, vacant_units: 0,
      expiring_leases: 0, total_properties: 3, active_tenants: 2,
    },
    outstanding_rent_status: {
      status: 'NO_BALANCES', needs_update: false,
      recorded_count: 0, current_count: 0, paid_count: 0,
      stale_count: 0, invalid_count: 0, missing_count: 0,
      message: 'No rent balances recorded for December 2026 yet.',
    },
  });
  const { context, document } = loadUi({ responses: { getDashboard: fixture } });
  context.loadDashboard();

  const kpis = document.getElementById('dash-kpis').innerHTML;
  assert.ok(kpis.includes(
    'summary-label">Recorded outstanding rent</div><div class="summary-value">—</div>'),
    'an unrecorded total is shown as a dash, not $0.00');
  assert.ok(kpis.includes(
    'summary-label">Tenants with outstanding rent</div><div class="summary-value">—</div>'),
    'an unrecorded tenant count is shown as a dash');
  assert.equal(kpis.includes('No rent balances recorded'), false,
    'the no-balances notice is not rendered on the metric cards');
  assert.equal(kpis.includes('Confirmed unpaid rent, excluding late fees'), false,
    'a missing balance is never labelled a confirmed zero');
  const attention = document.getElementById('dash-exceptions').innerHTML;
  assert.ok(attention.includes('No rent balances recorded for December 2026 yet.'));
  assert.ok(attention.includes('Update balances'));
  assert.equal(attention.includes('No outstanding balances have been recorded'), false,
    'the developer-oriented no-balances message is removed from the dashboard (FR-08)');
});

test('INC-09: the tenant property selector excludes deactivated properties but keeps the current one', () => {
  const { context, document } = loadUi({
    responses: {
      listProperties: [
        { property_id: 'PROP-AC-01', property_label: 'Active One', city: 'Macon', active: true },
        { property_id: 'PROP-IN-01', property_label: 'Inactive One', city: 'Macon', active: false },
      ],
      getTenant: {
        tenant_id: 'T-001', name: 'Alpha Tenant', property_id: 'PROP-IN-01',
        email: '', phone_e164: '', unit: '', city: '', state: '', zip: '',
        active: true, preferred_channel: '', occupancy: 'OCCUPIED', email_allowed: true,
      },
    },
  });

  // The add form offers only active properties.
  let values = document.getElementById('tf-property').options.map(o => o.value);
  assert.ok(values.includes('PROP-AC-01'));
  assert.equal(values.includes('PROP-IN-01'), false);

  // Editing a tenant assigned to a now-inactive property keeps it selectable so
  // the historical assignment survives the edit.
  context.openTenantForm('T-001');
  values = document.getElementById('tf-property').options.map(o => o.value);
  assert.ok(values.includes('PROP-IN-01'), 'current inactive assignment stays selectable');
  assert.equal(document.getElementById('tf-property').value, 'PROP-IN-01');

  // Reopening the add form removes the inactive property again.
  context.openTenantForm();
  values = document.getElementById('tf-property').options.map(o => o.value);
  assert.equal(values.includes('PROP-IN-01'), false);
});

test('INC-09: property rows bind actions via data attributes, not inline handlers', () => {
  const { context, document } = loadUi({
    responses: {
      listProperties: [{
        property_id: 'PROP-WR-01', property_label: 'DEMO WR Property 01',
        address_1: '1 Main St', unit: 'Apt 1', city: 'Warner Robins',
        state: 'GA', zip: '31088', active: true,
        updated_at_display: '11/20/2026, 12:00 PM',
      }],
    },
  });
  context.showPropertiesView('properties');
  const row = document.getElementById('property-table-body').children[0];
  assert.equal(/onclick=/.test(row.innerHTML), false, 'no executable inline handler');
  assert.ok(row.innerHTML.includes('data-property-action="edit"'));
  assert.ok(row.innerHTML.includes('data-property-id="PROP-WR-01"'));
  assert.ok(row.innerHTML.includes('data-property-action="deactivate"'));
});

test('an acknowledged non-split operation exposes safe reconcile and evidence controls', () => {
  const { context, document } = loadUi({
    responses: {
      getOperationRecoveryReport: {
        success: true,
        operations: [],
        unresolved_count: 0,
        blocking_operations: [{
          operation_id: 'OP-00030',
          action: 'TENANT_SAVE',
          status: 'COMPLETE_AUDIT_PENDING',
          split: false,
          message: 'The business change was saved but its activity record was not finished.',
          writes: [{ tab: 'Tenants', id: 'T-001', state: 'PRESENT' }],
        }],
        blocking_count: 1,
        notification_blocking_count: 1,
        notification_blocking_ids: ['OP-00030'],
        truncated: false,
        blocking_truncated: false,
        errors: [],
      },
    },
  });
  context.loadLedgerRecovery();
  const html = document.getElementById('ledger-recovery').innerHTML;
  assert.ok(html.includes('data-recovery-id="OP-00030"'),
    'the safe completion path is reachable from the UI');
  assert.ok(html.includes('data-recovery-evidence="OP-00030"'));
});

test('an acknowledged split operation does not offer an evidence control', () => {
  const { context, document } = loadUi({
    responses: {
      getOperationRecoveryReport: {
        success: true,
        operations: [],
        unresolved_count: 0,
        blocking_operations: [{
          operation_id: 'OP-00031',
          action: 'TENANT_SAVE',
          status: 'PARTIAL',
          split: true,
          message: 'Only part of the operation was saved.',
          writes: [{ tab: 'Tenants', id: 'T-001', state: 'PRESENT' }],
        }],
        blocking_count: 1,
        notification_blocking_count: 1,
        notification_blocking_ids: ['OP-00031'],
        truncated: false,
        blocking_truncated: false,
        errors: [],
      },
    },
  });
  context.loadLedgerRecovery();
  const html = document.getElementById('ledger-recovery').innerHTML;
  assert.equal(html.includes('data-recovery-evidence="OP-00031"'), false);
  assert.ok(html.includes('Evidence cannot clear a split operation'));
});
