import assert from 'node:assert/strict';
import { ConnectorEngine } from '../connector-engine.js';

const originalFetch = globalThis.fetch;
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

  console.log('OK: REST descarta/acepta lectura inicial según configuración, deduplica respuestas y cancela sondeos detenidos.');
} finally {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
}
