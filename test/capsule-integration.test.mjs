import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileCapsule } from '../src/capsule.mjs';
import { CapsuleServer } from '../src/capsule-server.mjs';
import { PulseScheduler } from '../src/scheduler.mjs';
import { verifyEquivalent } from '../src/verify.mjs';

// Synthetic authenticated session identity. The browser's expected generation
// is not authorization; the server resolves a trusted session and each ACL.
const session = Object.freeze({});
const companyDTO = { currency: 'BYN' };
const catalogDTO = { items: [{ id: 'coffee', price: 520 }] };
function makeServer() {
  const trace = [];
  const allowed = context => context.tenant === 'shop-a' && context.route === 'catalog';
  const server = new CapsuleServer({
    authenticate: async ({ requestContext }) => {
      trace.push('authenticate');
      if (requestContext !== session) throw new Error('denied');
      return { tenant: 'shop-a', route: 'catalog', generation: 1, principalContext: session };
    },
    operations: {
      company: { method: 'GET', readOnly: true, argsSchema: {}, outputSchema: { currency: 'string' },
        authorize: ({ context }) => { trace.push('acl-company'); return allowed(context); },
        execute: async () => { trace.push('company'); return { ...companyDTO, internalMargin: 7 }; } },
      catalog: { method: 'GET', readOnly: true, argsSchema: {}, outputSchema: { items: [{ id: 'string', price: 'number' }] },
        authorize: ({ context }) => { trace.push('acl-catalog'); return allowed(context); },
        execute: async () => { trace.push('catalog'); return { ...catalogDTO, internalStockCost: 3 }; } },
    },
    aggregates: {
      'catalog.start': { route: 'catalog', argsSchema: {}, members: [
        { id: 'company', operation: 'company', deps: [], mapArgs: () => ({}) },
        { id: 'catalog', operation: 'catalog', deps: ['company'], mapArgs: () => ({}) },
      ] },
    },
    concurrency: 2,
  });
  return { server, trace };
}

test('Capsule compiler + authorized server aggregate + scheduler: original results, readiness, no protected fields', async () => {
  const { server, trace } = makeServer();
  const tasks = [
    { id: 'shell', deps: [], effect: 'asset', bytes: 1000, serverMs: 1, run: () => ({ shell: true }) },
    { id: 'company', deps: ['shell'], effect: 'read', bytes: 2000, serverMs: 20, run: () => companyDTO },
    { id: 'catalog', deps: ['company'], effect: 'read', bytes: 3000, serverMs: 20, run: () => catalogDTO },
    { id: 'ready', deps: ['catalog', 'company'], effect: 'local', bytes: 0, serverMs: 1,
      run: ({ results }) => ({ currency: results.get('company').currency, ...results.get('catalog') }) },
    { id: 'optional', deps: ['shell'], effect: 'asset', bytes: 50000, serverMs: 5, run: () => ({ deferred: true }) },
  ];
  const plan = compileCapsule({ tasks, targets: ['ready'], network: { rttMs: 400, downKbps: 1600 }, concurrency: 2,
    bundles: [{ id: 'catalog.start', members: ['company', 'catalog'], bytes: 5000, serverMs: 40,
      run: async ({ signal }) => (await server.execute({ aggregate: 'catalog.start', args: {} },
        { requestContext: session, expectedGeneration: 1, signal })).members }],
  });
  assert.deepEqual(plan.selectedBundles, ['catalog.start']);
  let first = false;
  const outcome = await new PulseScheduler({ concurrency: 2, strictReadiness: true }).run(plan.tasks, {
    onReady: snap => {
      assert(snap.isCurrent());
      assert.deepEqual(snap.results.get('ready'), { currency: 'BYN', ...catalogDTO });
      assert(!snap.results.has('optional'));
      first = true;
    },
  });
  assert(first);
  assert.equal(verifyEquivalent(companyDTO, outcome.results.get('company')).ok, true);
  assert.equal(verifyEquivalent(catalogDTO, outcome.results.get('catalog')).ok, true);
  assert.equal(verifyEquivalent({ currency: 'BYN', ...catalogDTO }, outcome.results.get('ready')).ok, true);
  const serialized = JSON.stringify([...outcome.results]);
  assert(!serialized.includes('internalMargin') && !serialized.includes('internalStockCost'));
  assert.deepEqual(trace, ['authenticate', 'acl-company', 'company', 'acl-catalog', 'catalog']);
});
