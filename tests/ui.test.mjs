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

  function makeRunner(onSuccess) {
    return new Proxy({}, {
      get(_target, method) {
        return function (...args) {
          calls.push({ method, args });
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

  function makeElement(id) {
    return {
      id,
      value: defaultValues[id] !== undefined ? defaultValues[id] : '',
      textContent: '',
      innerHTML: '',
      checked: false,
      options: [],
      children: [],
      style: {},
      classList: { add() {}, remove() {}, contains() { return false; } },
      appendChild(child) { this.children.push(child); },
      addEventListener() {},
    };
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
            return { withFailureHandler() { return makeRunner(onSuccess); } };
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

  return { context, calls, elements, document };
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
