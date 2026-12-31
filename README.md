# TEZAM Pulse ⚡

**Action-first scheduling SDK / исследовательский прототип.** v0.7.0-alpha.1 · Private R&D.

Pulse управляет не просто временем загрузки страницы, а временем до конкретного полезного действия (каталог доступен, можно выбрать товар, открыть бронь). Сначала критический граф, затем остальные операции. Браузер и сервер не меняют криптографию, авторизацию или бизнес-правила.

## Pulse Capsule (v0.2)

Action-specific graph compiler, trusted server aggregate adapter and conservative Vite asset frontier. `npm run bench:capsule` measures the actual compiler on the synthetic shared-link fixture. Combined declared split+aggregate reduced first-action p50 by 41.6% on modeled 2G and 36.0% on modeled Slow 4G; an expensive candidate is automatically rejected. The complete logical workload is preserved; no real TEZAM acceleration has been measured. See [Capsule architecture, full benchmark and local TEZAM audit](docs/CAPSULE.md). Interactive browser demo: `/examples/capsule-demo.html` after `npm run demo`. Use `npm run bench:assets -- --help` for offline Vite manifest audit.

## Что реализовано

| Модуль | Возможность |
|---|---|
| `PulseScheduler` | Явный DAG, проверка циклов, наследование приоритета, оценка оставшегося критического пути, лимит параллельных задач на запуск, строгий readiness gate, отмена и поколение навигации |
| `PulseObserver` | События и waterfall, подтверждённые зависимости, оценка критического пути, отметки готовности, опциональный Resource Timing без сырых URL/headers/body |
| `SafeReadClient` | Разрешённые GET-чтения, изолированные контексты, opt-in объединение одинаковых запросов в одном scope только пока они выполняются, отмена и защита от устаревших ответов |
| `verifyEquivalent` | Строгое сравнение JSON-результатов и явных доверенных политик, диагностика без чувствительных значений |
| `compileActionFrontier` | Эксперимент с эквивалентными состояниями для конечной модели разрешённых чтений и ограниченного горизонта действий |

Это не автоматический оптимизатор любого сайта на данном этапе: зависимости и безопасные операции объявляет разработчик, браузерный сбор наблюдений не доказывает причинность. Модуль Action Frontier работает с явно заданной конечной моделью, а не произвольным программным кодом. Существующие графовые планировщики — близкий prior art; научная новизна пока не установлена. [R&D roadmap](docs/RESEARCH.md).

## Запуск (без внешних npm-зависимостей)

Node.js 20+ (разработка на Node.js 24), Python 3 нужен только для удобного локального демо. TypeScript declaration files verified with the existing TEZAM TypeScript compiler on Windows (strict NodeNext, including public package imports in test/type-smoke.mts).

```sh
npm test                # unit + integration tests
npm run bench           # моделируемая сеть + локальные таймеры, без Интернета
npm run demo            # открыть http://127.0.0.1:8765/examples/demo.html
```

## Пример SDK

```js
import { PulseScheduler, PulseObserver, SafeReadClient, verifyEquivalent } from './src/index.mjs';

const observer = new PulseObserver();
const scheduler = new PulseScheduler({ concurrency: 4, strictReadiness: true,
  onEvent: observer.onEvent });

// Здесь фиктивные данные. В интеграции execute использует обычный
// аутентифицированный клиент приложения с серверной ACL.
const reads = new SafeReadClient({ operations: {
  company: { method: 'GET', dedupe: true, execute: async () => ({ currency: 'BYN' }) },
  catalog: { method: 'GET', dedupe: true, execute: async () => [{ id: 'coffee', price: 5 }] }
}});
const route = {};    // opaque UI scope; never a token or tenant identifier
const scope = reads.createScope({ tenant: 'demo', authContext: {}, generation: 1 });
const tasks = [
  { id: 'company', priority: 'critical', run: ({ signal }) =>
    reads.read(scope, { operation: 'company', method: 'GET' }, { signal }) },
  { id: 'catalog', priority: 'critical', run: ({ signal }) =>
    reads.read(scope, { operation: 'catalog', method: 'GET' }, { signal }) },
  { id: 'first-action', deps: ['company', 'catalog'], priority: 'critical',
    run: ({ results }) => ({ currency: results.get('company').currency,
      cards: results.get('catalog') }) },
  { id: 'optional', priority: 'background', run: async () => ({ loaded: true }) }
];
observer.declareTasks(tasks);
const outcome = await scheduler.run(tasks, {
  scope: route, generation: 1,
  onReady: ({ results, isCurrent, elapsedMs }) => {
    if (!isCurrent() || !reads.isCurrent(scope)) return;
    const data = results.get('first-action');
    const check = verifyEquivalent({ currency: 'BYN', cards: [{ id: 'coffee', price: 5 }] }, data);
    if (check.ok) {
      // Render data now; background work does not block this callback.
      console.log('Actionable:', data, elapsedMs);
      observer.markReady('catalog-ready', { dependsOn: ['first-action'], atMs: elapsedMs });
    }
  }
});
// outcome resolves only after all work; readiness is separate from completion.
console.log(observer.report()); // export sanitized report only, not outcome.events
reads.invalidate(scope);
scheduler.releaseScope(route);
```

`onReady` is a private application callback, not telemetry; it receives only the completed critical-closure values and an `isCurrent()` guard. It fires immediately with an empty map for graphs with no critical task. Use a synchronous guarded UI commit or recheck before applying any async callback result. `strictReadiness: true` holds unrelated visible and background work until the critical closure completes. `false` allows visible tasks to share spare slots with critical work; use only after validating the network/task model. A failed operation aborts the current run. Cancellation is cooperative: already started tasks that ignore AbortSignal can still execute; never schedule irreversible mutations speculatively. `isCurrent()` immediately before applying results is required. Scope passed to raw events is opaque, not secret; use the sanitized observer for telemetry.

The read adapter supports explicit trusted aggregate endpoints, but `batch()` by itself is ordered aggregation/deduplication, not one HTTP request. Never expose a generic server proxy accepting user-selected arbitrary URLs or methods. Every server endpoint must enforce tenant and user authorization independently. Do not treat successful client-side Verify as a formal security proof.

## First controlled experiment

Same 19 reads and 471.29 KiB full fixture workload, 30 virtual trials per model profile; median milliseconds until first action (lower is better). These are **simulated** timings, not production network measurements. All scenario outputs match.

| Profile | Sequential | Manually optimized | Pulse relaxed | Pulse strict |
|---|---:|---:|---:|---:|
| Good | 824 | 421 | 427 | 421 |
| Slow 4G model | 4,109 | 1,854 | 1,846 | 1,782 |
| 2G model | 10,960 | 7,390 | 13,483 | 7,390 |

Key finding: on the modeled 2G bottleneck, unrestricted optional work *worsens* readiness. Strict prioritization improves over relaxed scheduling by 45.2% and the sequential baseline by 32.6%; it matches a strong manual baseline. On modeled Slow 4G, strict improves 3.9% versus manual. On good network, it matches manual. Full work/bytes unchanged in this experiment; strict mode changes when optional bytes are sent. Local timer test separately exercises the real scheduler with artificial waits, not a radio/network benchmark. See `bench/benchmark.mjs` for p95, completion, bytes, requests, validation and reproducibility.

Action Frontier toy tests: 128 synthetic booking states reduce to 4 distinct behavior classes at horizon 2 (not bytes or measured production savings); 200 catalog states reduce to 2 classes at horizon 4. A separate deliberately duplicated, unrolled authorized read tree had 121 nodes and 9,201 JSON bytes versus 9 quotient nodes and 908 bytes; all 121 traces matched. This ~90% byte reduction is relative to that deliberately duplicated tree, not an already optimized API or a production result. Correctness is checked against exhaustive traces in small finite models. All transmitted observations must already be authorized, not merely accessible later. Real data must be revalidated and commitments executed authoritatively by the server.

## Next

TEZAM pilot with feature flag: admin catalog, Telegram Mini App, tenant web storefront; original vs optimized conventional vs Pulse with identical actions, outputs, cache/device/network, p50/p95. No code from the existing private TEZAM repository or live credentials is bundled. No production changes are made by this prototype. More detail: [research roadmap](docs/RESEARCH.md) and [TEZAM pilot integration contract](docs/TEZAM-INTEGRATION.md).

Public source for experimental R&D; package remains private and UNLICENSED. No automatic npm publication.

## Asset Capsule (v0.3.0-alpha.1)

Build-time Vite integration and route-aware resource selection:
[Asset Capsule integration](docs/ASSET-CAPSULE.md). Explicit independent
entry variants, strict static closure, monorepo source identifiers, measured
encoded payload model, declared demand and conservative legacy selection.
No automatic source splitting or production speed claim.

## Action Compiler (v0.4.0-alpha.1)

[Action Compiler integration and isolated browser fixture](docs/ACTION-COMPILER.md). Bounded counterexample-guided search over declared tasks, isolated action replays, protected roots, training/holdout and conservative scheduler-plan activation.

## Build Delivery Audit (v0.5.0-alpha.1)

[Build Delivery Audit](docs/BUILD-DELIVERY-AUDIT.md) checks declared route and offline dependency closure against the build and actual precache list. Report-only; no automatic removal or functional offline guarantee.

## Pulse Journey (v0.6)
Deterministic browser journey audit and paired performance/equivalence gate. See [Journey](docs/JOURNEY.md).

## Pulse Journey Selector (v0.7)
Deterministic candidate selection with paired trials and isolated holdout confirmation. See [Journey Selector](docs/JOURNEY-SELECTOR.md).

## Pulse Journey Planner (v0.8)
Deterministic graph-derived stage plans, paired verification, explicit bounded stage execution, and opt-in compatible release selection. See [Journey Planner](docs/JOURNEY-PLANNER.md).

## Pulse Execution Witness & Signed Release (v0.9)
Measured task execution, transcript commitment, ECDSA-scoped build-bound releases, and offline JSON CLI. See [architecture](docs/ARCHITECTURE.md) and [release integration](docs/RELEASE-CERTIFICATE.md). The Python adapter exercises planning portability, not universal automatic acceleration.

## Pulse Public Delivery & Waste Audit (v0.10)
Lossless public table packing and versioned deltas, measured conventional-vs-Pulse wire selection, atomic snapshot store, deterministic [Waste Audit](docs/WASTE-AUDIT.md) and [Mobile Usability Audit](docs/MOBILE-AUDIT.md). See [Public Delivery](docs/PUBLIC-DELIVERY.md) for controlled mobile results and required integration boundaries.
