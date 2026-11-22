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
