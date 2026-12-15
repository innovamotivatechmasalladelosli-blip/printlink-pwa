import assert from 'node:assert/strict';
import { ConnectorEngine } from '../connector-engine.js';

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;
const originalWebSocket = globalThis.WebSocket;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
const timers = new Map();
let timerId = 0;
globalThis.setTimeout = (callback, delay) => {
  const id = ++timerId;
  timers.set(id, { callback, delay });
  return id;
};
globalThis.clearTimeout = id => timers.delete(id);
const response = payload => ({ ok: true, status: 200, json: async () => payload });
const settle = async () => { for (let i = 0; i < 16; i += 1) await Promise.resolve(); };
const fireTimer = delay => {
  const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay);
  assert.ok(entry, `timer de ${delay} ms disponible`);
  timers.delete(entry[0]);
  entry[1].callback();
};

try {
  const project = { id: 'rest-test', name: 'Prueba REST', source: { type: 'rest', url: 'https://api.example.test/events', intervalMs: 5000 } };
  let pages = [[{ event: 'anterior' }], [{ event: 'anterior' }, { event: 'nuevo' }]];
  globalThis.fetch = async () => response(pages.shift());
  const events = [];
  const engine = new ConnectorEngine();
  engine.start(project, async event => events.push(event));
  await settle();
  assert.equal(events.length, 0, 'por omisión la primera respuesta solo establece referencia');
  assert.equal(engine.activeCount(), 1);
  fireTimer(5000);
  await settle();
  assert.deepEqual(events, [{ event: 'nuevo' }], 'solo emite el nuevo elemento de un arreglo sin ID');
  engine.stop(project.id);
  assert.equal(engine.activeCount(), 0);

  const initialProject = { ...project, id: 'rest-initial', source: { ...project.source, emitInitial: true } };
  globalThis.fetch = async () => response({ event: 'inicio' });
  const initialEvents = [];
  const initialEngine = new ConnectorEngine();
  initialEngine.start(initialProject, async event => initialEvents.push(event));
  await settle();
  assert.deepEqual(initialEvents, [{ event: 'inicio' }], 'puede procesar la primera respuesta por configuración');
  initialEngine.stop(initialProject.id);

  globalThis.fetch = async () => response([
    { id: 'same', event: 'primero' }, { id: 'same', event: 'duplicado' }, { id: 'other', event: 'otro' }
  ]);
  const duplicateEvents = [];
  const duplicateEngine = new ConnectorEngine();
  const duplicateProject = { ...project, id: 'rest-initial-dedupe', source: { ...project.source, emitInitial: true } };
  duplicateEngine.start(duplicateProject, async event => duplicateEvents.push(event));
  await settle();
  assert.deepEqual(duplicateEvents, [{ id: 'same', event: 'primero' }, { id: 'other', event: 'otro' }], 'deduplica IDs también cuando se habilita la primera lectura');
  duplicateEngine.stop(duplicateProject.id);

  let resolvePending;
  globalThis.fetch = () => new Promise(resolve => { resolvePending = resolve; });
  const cancelledEvents = [];
  const cancelEngine = new ConnectorEngine();
  const cancelProject = { ...project, id: 'rest-cancel' };
  cancelEngine.start(cancelProject, async event => cancelledEvents.push(event));
  await settle();
  cancelEngine.stop(cancelProject.id);
  resolvePending(response({ id: 'late', event: 'respuesta tardía' }));
  await settle();
  assert.equal(cancelledEvents.length, 0, 'una respuesta que termina tras detenerse no se procesa');

  globalThis.fetch = async () => response([{ id: 1 }, { id: 2 }]);
  const probe = await new ConnectorEngine().probe(project);
  assert.match(probe, /HTTP 200; JSON válido \(2 elementos\)/, 'la sonda REST consulta la fuente real y valida JSON');

  class FakeEventSource {
    constructor(url) { this.url = url; this.listeners = new Map(); this.closed = false; FakeEventSource.last = this; }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    close() { this.closed = true; }
  }
  globalThis.EventSource = FakeEventSource;
  const sseProject = { id: 'sse-test', name: 'SSE personalizado', source: { type: 'sse', url: 'https://api.example.test/stream', eventName: 'order.created' } };
  const sseEvents = [];
  const sseEngine = new ConnectorEngine();
  sseEngine.start(sseProject, async event => sseEvents.push(event));
  FakeEventSource.last.listeners.get('order.created')({ data: '{"id":"sse-1"}' });
  await settle();
  assert.deepEqual(sseEvents, [{ id: 'sse-1' }], 'recibe eventos SSE personalizados configurados');
  sseEngine.stop(sseProject.id);
  assert.equal(FakeEventSource.last.closed, true, 'detener cierra el flujo SSE');

  class FakeWebSocket {
    static CONNECTING = 0;
    static CLOSING = 2;
    constructor(url) { this.url = url; this.readyState = 0; FakeWebSocket.last = this; }
    close(code, reason) {
      this.closeArgs = [code, reason];
      this.readyState = 3;
      this.onclose?.({ code, reason });
    }
  }
  globalThis.WebSocket = FakeWebSocket;
  const websocketProject = { id: 'ws-test', name: 'WebSocket', source: { type: 'websocket', url: 'wss://api.example.test/events' } };
  const websocketEvents = [];
  const websocketEngine = new ConnectorEngine();
  websocketEngine.start(websocketProject, async event => websocketEvents.push(event));
  FakeWebSocket.last.onopen();
  FakeWebSocket.last.onmessage({ data: '{"id":"ws-1"}' });
  await settle();
  assert.deepEqual(websocketEvents, [{ id: 'ws-1' }], 'procesa mensajes WebSocket JSON');
  websocketEngine.stop(websocketProject.id);
  assert.deepEqual(FakeWebSocket.last.closeArgs, [1000, 'Conector detenido desde PrintLink']);
  assert.equal(websocketEngine.activeCount(), 0, 'detener WebSocket elimina el estado activo');

  console.log('OK: REST deduplica y cancela; SSE nombrado y WebSocket procesan mensajes y se detienen correctamente.');
} finally {
  globalThis.fetch = originalFetch;
  if (originalEventSource === undefined) delete globalThis.EventSource;
  else globalThis.EventSource = originalEventSource;
  globalThis.WebSocket = originalWebSocket;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
}
