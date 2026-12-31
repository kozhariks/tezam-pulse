/** TEZAM Pulse interactive prototype. Synthetic same-work experiment, no network calls. */
import { PulseScheduler } from '../src/scheduler.mjs';

// Model parameters, not measured network profiles or official DevTools presets.
const NETWORKS = Object.freeze({
  '2g': Object.freeze({ rttMs: 480, kbps: 45, name: '2G · модель' }),
  '4g': Object.freeze({ rttMs: 220, kbps: 180, name: '4G · модель' }),
  wifi: Object.freeze({ rttMs: 45, kbps: 1600, name: 'Wi-Fi · модель' }),
});
// A single simulated script runs about 3× faster than its displayed simulated time.
const TIME_SCALE = 0.33;
const READY_ID = 'ready';
const TASKS = Object.freeze([
  { id: 'shell', name: 'Оболочка', deps: [], priority: 'critical', kb: 78, processingMs: 90 },
  { id: 'auth', name: 'Вход', deps: [], priority: 'critical', kb: 2, processingMs: 110 },
  { id: 'company', name: 'Настройки', deps: [], priority: 'critical', kb: 4, processingMs: 70 },
  { id: 'permissions', name: 'Права доступа', deps: ['auth'], priority: 'critical', kb: 1.4, processingMs: 70 },
  { id: 'categories', name: 'Категории', deps: ['company'], priority: 'critical', kb: 7, processingMs: 65 },
  { id: 'catalog', name: 'Первые товары', deps: ['categories', 'permissions'], priority: 'critical', kb: 24, processingMs: 180 },
  { id: READY_ID, name: 'Каталог готов', deps: ['shell', 'auth', 'catalog'], priority: 'critical', kb: 0, processingMs: 0 },
  { id: 'images', name: 'Фотографии', deps: ['catalog'], priority: 'visible', kb: 64, processingMs: 65 },
  { id: 'cart', name: 'Корзина (чтение)', deps: ['auth'], priority: 'visible', kb: 3, processingMs: 85 },
  { id: 'recommendations', name: 'Рекомендации', deps: ['catalog'], priority: 'visible', kb: 15, processingMs: 120 },
  { id: 'booking', name: 'Модуль записи', deps: ['auth', 'company'], priority: 'background', kb: 19, processingMs: 70 },
  { id: 'tips', name: 'Подсказки', deps: ['shell'], priority: 'background', kb: 31, processingMs: 60 },
  { id: 'analytics', name: 'Сводка метрик', deps: [READY_ID], priority: 'background', kb: 0.6, processingMs: 60 },
].map(task => Object.freeze({ ...task, deps: Object.freeze(task.deps) })));
const NETWORK_COUNT = TASKS.filter(task => task.id !== READY_ID).length;
const TOTAL_KB = TASKS.reduce((sum, task) => sum + task.kb, 0);
const byId = new Map(TASKS.map(task => [task.id, task]));
const timeNow = () => performance.now() / TIME_SCALE;

function abortError() { return new DOMException('Simulation cancelled', 'AbortError'); }
function throwIfAborted(signal) { if (signal?.aborted) throw abortError(); }
function sleepSim(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(finish, Math.max(0, ms * TIME_SCALE));
    function finish() { signal?.removeEventListener('abort', cancel); resolve(); }
    function cancel() { clearTimeout(timer); signal?.removeEventListener('abort', cancel); reject(abortError()); }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

/**
 * One link per strategy. In-flight synthetic responses share that side's total
 * bandwidth (max-min fair allocation over each timer interval). RTT/processing
 * can overlap; bandwidth cannot magically multiply with concurrency. Timers are
 * intentionally an accelerated model, not an actual HTTP implementation.
 */
class SimulatedLink {
  #network;
  #active = new Set();
  #timer = null;
  #last = 0;
  #closed = false;
  constructor(profile) { this.#network = profile; }
  async exchange(task, signal) {
    if (this.#closed) throw abortError();
    throwIfAborted(signal);
    await sleepSim(this.#network.rttMs + task.processingMs, signal);
    if (this.#closed) throw abortError();
    throwIfAborted(signal);
    if (task.kb > 0) await this.#transfer(task.kb, signal);
    throwIfAborted(signal);
    return { task: task.id, schemaVersion: 1, bytes: Math.round(task.kb * 1000), data: `demo:${task.id}` };
  }
  #transfer(kb, signal) {
    return new Promise((resolve, reject) => {
      if (this.#closed || signal?.aborted) return reject(abortError());
      // Account for transfer time before adding a new participant.
      this.#pump();
      const job = { remaining: kb, resolve, reject, signal, cancel: null };
      job.cancel = () => {
        if (!this.#active.delete(job)) return;
        signal?.removeEventListener('abort', job.cancel);
        reject(abortError());
        this.#stopIfIdle();
      };
      this.#active.add(job);
      signal?.addEventListener('abort', job.cancel, { once: true });
      if (this.#timer === null) {
        this.#last = timeNow();
        this.#timer = setInterval(() => this.#pump(), 16);
      }
    });
  }
  #pump() {
    if (!this.#active.size) return;
    const now = timeNow();
    let capacity = Math.max(0, now - this.#last) * this.#network.kbps / 1000;
    this.#last = now;
    // Redistribute unused capacity from completed transfers to remaining jobs.
    while (capacity > 1e-8 && this.#active.size) {
      const share = Math.min(capacity / this.#active.size, ...[...this.#active].map(job => job.remaining));
      if (share <= 0) break;
      capacity -= share * this.#active.size;
      for (const job of this.#active) job.remaining -= share;
      for (const job of [...this.#active]) {
        if (job.remaining <= 1e-8) {
          this.#active.delete(job);
          job.signal?.removeEventListener('abort', job.cancel);
          job.resolve();
        }
      }
    }
    this.#stopIfIdle();
  }
  #stopIfIdle() {
    if (!this.#active.size && this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }
  close() {
    this.#closed = true;
    for (const job of [...this.#active]) job.cancel();
    this.#stopIfIdle();
  }
}

function createTasks(link, profile) {
  return TASKS.map(task => ({
    id: task.id,
    deps: [...task.deps],
    priority: task.priority,
    estimateMs: task.id === READY_ID ? 0 : profile.rttMs + task.processingMs + task.kb / profile.kbps * 1000,
    async run({ signal, results }) {
      throwIfAborted(signal);
      // Invariant: dependent tasks never get incomplete dependency data.
      for (const dependency of task.deps) {
        if (!results?.has(dependency)) throw new Error(`Missing declared dependency: ${dependency}`);
      }
      if (task.id === READY_ID) return { task: READY_ID, schemaVersion: 1, bytes: 0, data: 'demo:catalogReady' };
      return link.exchange(task, signal);
    },
  }));
}

async function runSerial(tasks, { signal, onEvent }) {
  const results = new Map();
  const t0 = timeNow();
  for (const task of tasks) {
    throwIfAborted(signal);
    const deps = new Map(task.deps.map(id => [id, results.get(id)]));
    const event = type => ({ type, taskId: task.id, atMs: timeNow() - t0, priority: task.priority, deps: task.deps });
    onEvent(event('start'));
    try {
      const result = await task.run({ signal, results: deps });
      throwIfAborted(signal);
      results.set(task.id, result);
      onEvent(event('complete'));
    } catch (error) {
      onEvent(event(error?.name === 'AbortError' ? 'abort' : 'error'));
      throw error;
    }
  }
  return { results, elapsedMs: timeNow() - t0 };
}

function makeBoard(selector) {
  const board = document.querySelector(selector);
  const rowsEl = board.querySelector('[data-rows]');
  const ticks = board.querySelector('[data-ticks]');
  const metrics = Object.fromEntries([...board.querySelectorAll('[data-metric]')].map(e => [e.dataset.metric, e]));
  const views = new Map();
  for (const task of TASKS) {
    const row = document.createElement('div');
    row.className = 'row';
    row.dataset.prio = task.priority;
    row.dataset.state = 'queued';
    const name = document.createElement('span');
    name.className = 'row-name';
    const dot = document.createElement('i');
    dot.className = `prio ${task.priority}`;
    dot.setAttribute('aria-hidden', 'true');
    name.append(dot, document.createTextNode(task.name));
    const track = document.createElement('div');
    track.className = 'track';
    track.title = task.id === READY_ID ? 'После полного завершения критических зависимостей' : `${task.kb} КБ · ${task.deps.length ? `Зависит от: ${task.deps.map(id => byId.get(id).name).join(', ')}` : 'Без зависимостей'}`;
    const bar = document.createElement('span');
    bar.className = 'bar';
    const marker = document.createElement('span');
    marker.className = 'ready-line';
    track.append(bar, marker);
    const icon = document.createElement('span');
    icon.className = 'row-state';
    icon.textContent = '·';
    icon.title = 'В очереди';
    row.append(name, track, icon);
    rowsEl.append(row);
    views.set(task.id, { row, bar, marker, icon });
  }
  let startAt = 0, readyAt = null, total = null, finished = false;
  const states = new Map();
  const reset = () => {
    startAt = timeNow(); readyAt = null; total = null; finished = false;
    states.clear();
    for (const task of TASKS) states.set(task.id, { state: 'queued', start: null, end: null });
  };
  reset();
  const onEvent = event => {
    const id = event.taskId ?? event.id;
    if (!states.has(id)) return;
    const state = states.get(id);
    const at = Number.isFinite(event.atMs) ? Math.max(0, event.atMs) : timeNow() - startAt;
    if (event.type === 'start') { state.state = 'running'; state.start = at; }
    else if (event.type === 'complete') {
      state.state = 'done'; state.end = at;
      if (id === READY_ID) readyAt = at;
    } else if (event.type === 'error') { state.state = 'failed'; state.end = at; }
    else if (event.type === 'abort') { state.state = 'aborted'; state.end = at; }
  };
  function settle(result, error = null) {
    finished = true;
    total = result ? result.elapsedMs : null;
    if (error) {
      const at = timeNow() - startAt;
      for (const state of states.values()) if (state.state === 'running') {
        state.state = error.name === 'AbortError' ? 'aborted' : 'failed'; state.end = at;
      }
    }
  }
  const activeTime = () => finished ? Math.max(0, total ?? 0, ...[...states.values()].map(s => s.end ?? 0)) : timeNow() - startAt;
  const stateText = {
    queued: ['·', 'В очереди'], running: ['▸', 'Выполняется'], done: ['✓', 'Завершено'],
    aborted: ['×', 'Отменено'], failed: ['!', 'Ошибка'],
  };
  const fmt = ms => `${(ms / 1000).toFixed(2).replace('.', ',')} с`;
  const render = (scaleMs, running = false) => {
    const elapsed = activeTime();
    const pct = ms => `${Math.max(0, Math.min(100, ms / scaleMs * 100))}%`;
    let doneCount = 0;
    for (const task of TASKS) {
      const state = states.get(task.id);
      if (state.state === 'done' && task.id !== READY_ID) doneCount++;
      const { row, bar, marker, icon } = views.get(task.id);
      row.dataset.state = state.state;
      const [symbol, description] = stateText[state.state];
      icon.textContent = symbol;
      icon.title = description;
      icon.setAttribute('aria-label', description);
      if (state.start != null) {
        const end = state.end ?? elapsed;
        bar.style.left = pct(state.start);
        bar.style.width = pct(Math.max(0, end - state.start));
        bar.title = `${fmt(state.start)} → ${fmt(end)}`;
      } else {
        bar.style.left = '0%'; bar.style.width = '0%'; bar.title = '';
      }
      marker.style.display = readyAt != null ? 'block' : 'none';
      marker.style.left = pct(readyAt ?? 0);
    }
    const secs = scaleMs / 1000;
    const labelFormat = n => `${n.toLocaleString('ru-RU', { maximumFractionDigits: 2 })}с`;
    if (ticks.dataset.scale !== String(scaleMs)) {
      ticks.dataset.scale = String(scaleMs);
      ticks.replaceChildren(...[0, .25, .5, .75, 1].map(f => {
        const span = document.createElement('span'); span.textContent = labelFormat(secs * f); return span;
      }));
    }
    metrics.ready.textContent = readyAt != null ? fmt(readyAt) : '—';
    metrics.total.textContent = total != null ? fmt(total) : '—';
    metrics.requests.textContent = `${doneCount}/${NETWORK_COUNT}`;
    metrics.requests.title = `${doneCount} сетевых задач из ${NETWORK_COUNT}${running ? ' · симуляция выполняется' : ''}`;
  };
  return { reset, onEvent, settle, render, activeTime, ready: () => readyAt, total: () => total, isFinished: () => finished };
}

function stableResults(results) {
  return JSON.stringify([...results].sort(([a],[b]) => a.localeCompare(b)));
}

const serialBoard = makeBoard('#serial-board');
const pulseBoard = makeBoard('#pulse-board');
const ui = {
  profile: document.querySelector('#profile'), concurrency: document.querySelector('#concurrency'),
  info: document.querySelector('#profile-info'), badge: document.querySelector('#pulse-badge'),
  run: document.querySelector('#run'), stop: document.querySelector('#stop'), status: document.querySelector('#status'),
  gain: document.querySelector('#gain'), gainNote: document.querySelector('#gain-note'),
  invariant: document.querySelector('#invariant'), summary: document.querySelector('#model-summary'),
};
let runNumber = 0, controller = null, animation = 0, axisMs = 10000;
const decimal = n => n.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
ui.summary.textContent = `${NETWORK_COUNT} сетевых задач, ${decimal(TOTAL_KB)} КБ, одна контрольная точка. Сеть и задержка моделируются, а PulseScheduler выполняется в браузере как настоящий код SDK. Скорость воспроизведения около ×3.`;

function changeProfile() {
  const profile = NETWORKS[ui.profile.value];
  ui.info.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = `${profile.rttMs} мс RTT · ${decimal(profile.kbps)} КБ/с`;
  ui.info.append(strong, document.createTextNode('Общие параметры каждого режима'));
  ui.badge.textContent = `DAG · ${ui.concurrency.value} потока`;
}
function status(text, state = '') {
  const dot = document.createElement('i');
  dot.className = `dot${state ? ' ' + state : ''}`;
  dot.setAttribute('aria-hidden', 'true');
  ui.status.replaceChildren(dot, document.createTextNode(text));
}
function gain() {
  const baseline = serialBoard.ready(), pulse = pulseBoard.ready();
  if (baseline == null || pulse == null || pulse <= 0) return;
  const saved = baseline - pulse;
  const pct = saved / baseline * 100;
  if (saved > 0) {
    ui.gain.textContent = `${(baseline / pulse).toFixed(2).replace('.', ',')}× быстрее`;
    ui.gainNote.textContent = `В модели: −${Math.round(pct)}% до действия относительно одного потока.`;
  } else {
    ui.gain.textContent = saved < 0 ? 'Преимущества нет' : 'Одинаково';
    ui.gainNote.textContent = saved < 0 ? `В модели Pulse на ${Math.round(-pct)}% медленнее; это тоже результат.` : 'В модели время до действия одинаково.';
  }
}
function renderLoop(id) {
  if (id !== runNumber) return;
  let actualMax = Math.max(serialBoard.activeTime(), pulseBoard.activeTime());
  if (actualMax > axisMs * 0.96) axisMs = Math.ceil(actualMax * 1.18 / 1000) * 1000;
  const running = Boolean(controller);
  serialBoard.render(axisMs, running);
  pulseBoard.render(axisMs, running);
  gain();
  if (running) animation = requestAnimationFrame(() => renderLoop(id));
}
async function start() {
  if (controller) return;
  cancelAnimationFrame(animation);
  const id = ++runNumber;
  const profile = NETWORKS[ui.profile.value];
  const concurrency = Number(ui.concurrency.value);
  changeProfile();
  const runCtl = new AbortController(); controller = runCtl;
  ui.run.disabled = true; ui.stop.disabled = false;
  ui.profile.disabled = true; ui.concurrency.disabled = true;
  ui.invariant.classList.remove('fail');
  ui.invariant.textContent = '○ Сверяем результаты двух запусков';
  ui.gain.textContent = '—'; ui.gainNote.textContent = 'Ожидаем обе контрольные точки…';
  status('Выполняется синтетический сценарий…', 'running');
  const sequentialBudget = TASKS.filter(t => t.id !== READY_ID).reduce((sum, t) => sum + profile.rttMs + t.processingMs + t.kb / profile.kbps * 1000, 0);
  axisMs = Math.max(1000, Math.ceil(sequentialBudget * 1.10 / 1000) * 1000);
  const serialLink = new SimulatedLink(profile);
  const pulseLink = new SimulatedLink(profile);
  serialBoard.reset(); pulseBoard.reset();
  const protectHandler = board => event => { if (id === runNumber) board.onEvent(event); };
  const serialHandler = protectHandler(serialBoard), pulseHandler = protectHandler(pulseBoard);
  const pulse = new PulseScheduler({ concurrency, clock: timeNow, onEvent: pulseHandler });
  renderLoop(id);
  try {
    function track(promise, board) {
      return promise.then(result => { board.settle(result); return result; }, error => { board.settle(null, error); throw error; });
    }
    // Both strategies begin on the same event-loop turn with independent equal links.
    const serialPromise = track(runSerial(createTasks(serialLink, profile), { signal: runCtl.signal, onEvent: serialHandler }), serialBoard);
    const pulsePromise = track(pulse.run(createTasks(pulseLink, profile), { signal: runCtl.signal, scope: 'demo-catalog', generation: id }), pulseBoard);
    const [sequential, optimized] = await Promise.allSettled([serialPromise, pulsePromise]);
    if (id !== runNumber) return;
    if (runCtl.signal.aborted) {
      status('Симуляция остановлена');
      ui.invariant.textContent = '○ Неполные результаты; сравнение не проведено';
      ui.gain.textContent = 'Остановлено';
      ui.gainNote.textContent = 'Сравнение отменено пользователем.';
    } else if (sequential.status === 'fulfilled' && optimized.status === 'fulfilled') {
      const same = stableResults(sequential.value.results) === stableResults(optimized.value.results);
      status(same ? 'Сценарий завершён, результаты совпали' : 'Сценарий завершён, результаты различаются', same ? 'done' : 'error');
      ui.invariant.classList.toggle('fail', !same);
      ui.invariant.textContent = same ? `✓ Эквивалентные результаты · ${decimal(TOTAL_KB)} КБ в каждом режиме` : '✕ Результаты неэквивалентны';
    } else {
      status('Сбой симуляции', 'error');
      ui.invariant.classList.add('fail');
      ui.invariant.textContent = '✕ Сравнение не завершено';
      ui.gain.textContent = '—'; ui.gainNote.textContent = 'Нельзя сравнить незавершённый сценарий.';
      // Only safe diagnostics: no values, URLs, credentials or application payloads.
      console.warn('Pulse demo execution failed', [sequential, optimized].map(x => x.status));
    }
  } finally {
    serialLink.close(); pulseLink.close();
    if (id === runNumber) {
      controller = null;
      ui.run.disabled = false; ui.stop.disabled = true;
      ui.profile.disabled = false; ui.concurrency.disabled = false;
      cancelAnimationFrame(animation);
      const elapsed = Math.max(serialBoard.total() ?? 0, pulseBoard.total() ?? 0, serialBoard.activeTime(), pulseBoard.activeTime());
      axisMs = Math.max(1000, Math.ceil(elapsed * 1.04 / 1000) * 1000);
      serialBoard.render(axisMs); pulseBoard.render(axisMs);
    }
  }
}

ui.run.addEventListener('click', start);
ui.stop.addEventListener('click', () => controller?.abort());
ui.profile.addEventListener('change', changeProfile);
ui.concurrency.addEventListener('change', changeProfile);
changeProfile();
serialBoard.render(axisMs); pulseBoard.render(axisMs);
// Auto-run once so a fresh local page illustrates the SDK without user setup.
requestAnimationFrame(start);
