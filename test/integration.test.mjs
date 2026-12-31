import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import {
  PulseScheduler, PulseStaleGenerationError, PulseObserver,
  SafeReadClient, SafeReadError, verifyEquivalent,
} from '../src/index.mjs';

// A single end-to-end fixture exercises the public SDK composition. No real
// credentials or external network requests; the trusted adapter stands in for
// the server's own authorization checks.
test('public SDK: authorize, supersede stale reads, schedule action frontier, verify and observe safely', async () => {
  const lane = Object.freeze({});
  const authContext = Object.freeze({ testOnlyCredential: 'PRIVATE_FIXTURE_AUTH_CONTEXT' });
  const tenant = 'fixture-shop';
  let releaseOld, announceOld;
  const oldStarted = new Promise((resolve) => { announceOld = resolve; });
  const oldGate = new Promise((resolve) => { releaseOld = resolve; });
  let oldAdapterSignal, firstReady = false;
  let catalogCalls = 0, optionalCalls = 0;
  const assertAuthorized = context => {
    assert.equal(context.tenant, tenant);
    assert.equal(context.authContext, authContext);
  };
  const reads = new SafeReadClient({ operations: {
    catalog: { method: 'GET', dedupe: true, execute: async ({ context, args, signal }) => {
      assertAuthorized(context);
      assert.equal(args.section, 'coffee');
      catalogCalls++;
      if (context.generation === 1) {
        oldAdapterSignal = signal;
        announceOld();
        // Intentionally ignores cancellation. The late result must remain unused.
        await oldGate;
        return { tenant, productId: 'stale-item', priceMinor: 999 };
      }
      assert.equal(context.generation, 2);
      return { tenant, productId: 'espresso', priceMinor: 350 };
    } },
    permissions: { method: 'GET', execute: async ({ context }) => {
      assertAuthorized(context);
      return { addToCart: true };
    } },
    recommendations: { method: 'GET', execute: async ({ context }) => {
      assertAuthorized(context);
      assert.equal(firstReady, true, 'optional read began before the action marker');
      optionalCalls++;
      return { ids: ['latte'] };
    } },
  } });
  const observer = new PulseObserver({ includeResourceOrigin: false });
  const allEvents = [];
  const scheduler = new PulseScheduler({ strictReadiness: true, concurrency: 4, onEvent: event => {
    allEvents.push(event);
    // Observer's graph covers this one run only; isolate each measurement epoch.
    if (event.generation !== 2) return;
    observer.onEvent(event);
    if (event.type === 'complete' && event.taskId === 'first-action') {
      firstReady = true;
      observer.markReady('catalog-ready', { dependsOn: ['first-action'], atMs: event.atMs });
    }
  } });
  const op = (operation, args = null) => ({ operation, method: 'GET', args });

  const scope1 = reads.createScope({ tenant, authContext, lane, generation: 1 });
  const outdated = scheduler.run([
    { id: 'old-catalog', priority: 'critical', run: ({ signal }) =>
      reads.read(scope1, op('catalog', { section: 'coffee' }), { signal }) },
  ], { scope: lane, generation: 1 });
  const staleRejected = assert.rejects(outdated, error => error instanceof PulseStaleGenerationError);
  await oldStarted;

  const scope2 = reads.createScope({ tenant, authContext, lane, generation: 2 });
  assert.equal(reads.isCurrent(scope1), false);
  assert.equal(reads.isCurrent(scope2), true);
  assert.equal(oldAdapterSignal.aborted, true);
  const tasks = [
    { id: 'catalog', priority: 'critical', run: ({ signal }) =>
      reads.read(scope2, op('catalog', { section: 'coffee' }), { signal }) },
    { id: 'permissions', priority: 'critical', run: ({ signal }) =>
      reads.read(scope2, op('permissions'), { signal }) },
    { id: 'first-action', deps: ['catalog', 'permissions'], priority: 'critical', run: ({ results }) => ({
      ...results.get('catalog'), action: 'open-add-to-cart', enabled: results.get('permissions').addToCart,
    }) },
    // Deliberately no dependency on first-action: strict scheduling should still defer this.
    { id: 'recommendations', priority: 'visible', run: ({ signal }) =>
      reads.read(scope2, op('recommendations'), { signal }) },
  ];
  assert.equal(observer.declareTasks(tasks), tasks.length);
  const current = scheduler.run(tasks, { scope: lane, generation: 2 });
  await staleRejected;
  // Late completion from transport that ignored cancellation cannot deliver stale data.
  releaseOld();
  const result = await current;
  await tick();

  assert.equal(catalogCalls, 2);
  assert.equal(optionalCalls, 1);
  assert.equal(result.isCurrent(), true);
  assert.equal(reads.isCurrent(scope2), true);
  const expected = { tenant, productId: 'espresso', priceMinor: 350,
    action: 'open-add-to-cart', enabled: true };
  const verdict = verifyEquivalent(expected, result.results.get('first-action'), {
    context: { tenant },
    policy: (value, { context }) => value.tenant === context.tenant && value.enabled === true,
  });
  assert.deepEqual(verdict, { ok: true, issues: [] });
  assert.equal(verifyEquivalent(expected, { ...expected, tenant: 'wrong-tenant' }, {
    context: { tenant }, policy: (value, {context}) => value.tenant === context.tenant,
  }).ok, false);
  const actionIndex = result.events.findIndex(e => e.taskId === 'first-action' && e.type === 'complete');
  const optionalIndex = result.events.findIndex(e => e.taskId === 'recommendations' && e.type === 'start');
  assert.ok(actionIndex >= 0 && optionalIndex > actionIndex);
  assert.equal(allEvents.some(e => e.generation === 1 && e.type === 'complete'), false);
  await assert.rejects(reads.read(scope1, op('catalog', { section: 'coffee' })),
    error => error instanceof SafeReadError && error.code === 'STALE_SCOPE');

  observer.recordResource({ entryType: 'resource', name: 'https://fixture-user:PRIVATE_RESOURCE_PASSWORD@private-fixture.invalid/private-path?token=PRIVATE_QUERY#PRIVATE_FRAGMENT',
    initiatorType: 'fetch', duration: 22, startTime: 8, transferSize: 10,
    authorization: 'PRIVATE_HEADER', body: 'PRIVATE_RESPONSE_BODY' });
  const report = observer.report();
  assert.equal(report.graph.valid, true);
  assert.equal(report.readyMarkers.length, 1);
  assert.equal(report.readyMarkers[0].criticalPath.valid, true);
  const serializedTelemetry = JSON.stringify({ report, events: allEvents, verdict });
  assert.doesNotMatch(serializedTelemetry, /PRIVATE_|fixture-user|private-path|private-fixture\.invalid|stale-item|testOnlyCredential/);
});
