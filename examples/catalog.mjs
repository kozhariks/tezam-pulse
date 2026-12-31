/**
 * A deliberately small, synthetic storefront fixture. It models first-entry work,
 * authorized catalog reads and optional sections; it contains no TEZAM customer
 * data, no actual credentials and no real network endpoint.
 *
 * `bytes` means response payload bytes in the model (after any compression).
 * `serverMs` is simulated server/parse/computation latency, not a TEZAM measurement.
 */
const tenant = { slug: 'fixture-shop', locale: 'ru', currency: 'BYN' };
const products = [
  { id: 'espresso', title: 'Эспрессо', price: 350 },
  { id: 'cappuccino', title: 'Капучино', price: 520 },
  { id: 'latte', title: 'Латте', price: 590 },
];

// Order is a plausible hand-written topological loading sequence, not production telemetry.
export const catalogSpecs = Object.freeze([
  { id: 'shell', deps: [], priority: 'critical', bytes: 12_000, serverMs: 16,
    value: () => ({ app: 'synthetic storefront' }) },
  { id: 'tenant', deps: ['shell'], priority: 'critical', bytes: 6_000, serverMs: 40,
    value: () => tenant },
  { id: 'auth', deps: ['shell'], priority: 'critical', bytes: 2_000, serverMs: 62,
    value: () => ({ authorized: true, role: 'customer' }) },
  { id: 'runtime', deps: ['shell'], priority: 'critical', bytes: 128_000, serverMs: 20,
    value: () => ({ started: true }) },
  { id: 'styles', deps: ['shell'], priority: 'critical', bytes: 30_000, serverMs: 12,
    value: () => ({ theme: 'dark' }) },
  { id: 'route', deps: ['tenant'], priority: 'critical', bytes: 3_000, serverMs: 38,
    value: (values) => ({ route: 'catalog', currency: values.get('tenant').currency }) },
  { id: 'catalog', deps: ['tenant', 'auth'], priority: 'critical', bytes: 18_000, serverMs: 94,
    value: (values) => {
      if (!values.get('auth').authorized) throw new Error('fixture authorization failed');
      return products;
    } },
  { id: 'price-availability', deps: ['catalog', 'auth'], priority: 'critical', bytes: 3_800, serverMs: 62,
    value: (values) => values.get('catalog').map(({ id, price }) => ({ id, price, available: true })) },
  { id: 'permissions', deps: ['auth'], priority: 'critical', bytes: 800, serverMs: 28,
    value: (values) => ({ addToCart: values.get('auth').role === 'customer' }) },
  { id: 'first-action', deps: ['runtime', 'styles', 'route', 'catalog', 'price-availability', 'permissions'],
    priority: 'critical', bytes: 0, serverMs: 10,
    value: (value) => {
      if (!value.get('runtime').started || !value.get('permissions').addToCart) throw new Error('action unavailable');
      const p = value.get('price-availability').find((item) => item.id === 'espresso');
      return { action: 'open-add-to-cart', enabled: p.available, productId: p.id,
        priceMinor: p.price, currency: value.get('route').currency, theme: value.get('styles').theme };
    } },
  // Optional work has genuine dependencies but is not necessary for the first action.
  { id: 'categories', deps: ['tenant'], priority: 'visible', bytes: 7_000, serverMs: 45,
    value: () => ['Кофе', 'Чай'] },
  { id: 'hero-image', deps: ['tenant'], priority: 'visible', bytes: 64_000, serverMs: 15,
    value: () => ({ kind: 'hero' }) },
  { id: 'product-image-1', deps: ['catalog'], priority: 'visible', bytes: 42_000, serverMs: 12,
    value: () => ({ kind: 'product-image', id: 'espresso' }) },
  { id: 'product-image-2', deps: ['catalog'], priority: 'visible', bytes: 46_000, serverMs: 12,
    value: () => ({ kind: 'product-image', id: 'cappuccino' }) },
  { id: 'product-image-3', deps: ['catalog'], priority: 'visible', bytes: 40_000, serverMs: 12,
    value: () => ({ kind: 'product-image', id: 'latte' }) },
  { id: 'recommendations', deps: ['catalog'], priority: 'background', bytes: 15_000, serverMs: 115,
    value: () => ['latte'] },
  { id: 'social-proof', deps: ['catalog'], priority: 'background', bytes: 9_000, serverMs: 78,
    value: () => ({ reviewCount: 0 }) },
  { id: 'loyalty-module', deps: ['auth', 'tenant'], priority: 'background', bytes: 15_000, serverMs: 85,
    value: () => ({ enabled: true }) },
  { id: 'booking-module', deps: ['tenant'], priority: 'background', bytes: 35_000, serverMs: 85,
    value: () => ({ enabled: false }) },
  { id: 'profile-summary', deps: ['auth'], priority: 'background', bytes: 6_000, serverMs: 60,
    value: () => ({ anonymousFixture: true }) },
].map(Object.freeze));

export const ACTION_READY = 'first-action';
export const expectedFirstAction = Object.freeze({ action: 'open-add-to-cart', enabled: true,
  productId: 'espresso', priceMinor: 350, currency: 'BYN', theme: 'dark' });

// This is an example of a dependency closure explicitly declared by developers,
// NOT automated semantic graph extraction. No mutation/booking/payment occurs.
export function catalogTasks(executor, specs = catalogSpecs) {
  return specs.map((spec) => ({
    id: spec.id,
    deps: [...spec.deps],
    priority: spec.priority,
    estimateMs: executor.estimate(spec),
    run: async ({ signal, results }) => {
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      await executor.request(spec);
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      const value = spec.value(results);
      if (spec.id === ACTION_READY) executor.markReady(value);
      return value;
    },
  }));
}
