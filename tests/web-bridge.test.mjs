import assert from 'node:assert/strict';
import {
  inspectBridgeMessage,
  installWebBridge,
  normalizeAllowedOrigins,
  normalizeSiteOrigin
} from '../web-bridge.js';

assert.equal(normalizeSiteOrigin('https://shop.example'), 'https://shop.example');
assert.equal(normalizeSiteOrigin('http://localhost:8000/'), 'http://localhost:8000');
assert.deepEqual(normalizeAllowedOrigins('https://shop.example\nhttps://shop.example/\nhttps://admin.example'), [
  'https://shop.example', 'https://admin.example'
]);
assert.throws(() => normalizeSiteOrigin('http://shop.example'), /HTTPS/);
assert.throws(() => normalizeSiteOrigin('https://shop.example/orders'), /sin ruta/);
assert.throws(() => normalizeSiteOrigin('https://*.example'), /comodines/);
assert.throws(() => normalizeSiteOrigin('https://user:pass@shop.example'), /credenciales/);
assert.throws(() => normalizeAllowedOrigins(Array.from({ length: 11 }, (_, index) => `https://shop${index}.example`)), /10 orígenes/);

const project = { id: 'project-1', name: 'Tickets tienda', integration: { allowedOrigins: ['https://shop.example'] } };
const getProject = id => id === project.id ? project : null;
const sessions = new Map();
let tokenCounter = 0;
const cryptoRef = { randomUUID: () => `session-token-${++tokenCounter}` };
const ping = {
  version: 1,
  type: 'printlink:ping',
  projectId: project.id,
  sessionId: 'session-1'
};
const handshake = inspectBridgeMessage(ping, {
  origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 10
});
assert.equal(handshake.ok, true);
assert.equal(handshake.kind, 'ping');
assert.equal(handshake.sessionToken, 'session-token-1');
assert.equal(inspectBridgeMessage(ping, { origin: 'https://shop.example.attacker.test', sourceIsOpener: true, getProject, sessions, cryptoRef }).ok, false, 'no acepta un dominio que solo comparte el prefijo');
assert.equal(inspectBridgeMessage(ping, { origin: 'https://shop.example', sourceIsOpener: false, getProject, sessions, cryptoRef }).ok, false, 'rechaza mensajes que no vienen del opener');
assert.equal(inspectBridgeMessage({ ...ping, projectId: 'missing' }, { origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef }).ok, false, 'no selecciona proyectos inexistentes');

const eventMessage = {
  version: 1,
  type: 'printlink:event',
  projectId: project.id,
  sessionId: ping.sessionId,
  sessionToken: handshake.sessionToken,
  requestId: 'req-1',
  event: { order: { id: 'ORD-17', customer: { name: 'Lucía' }, total: 125.5 } }
};
const accepted = inspectBridgeMessage(eventMessage, {
  origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 11
});
assert.equal(accepted.ok, true);
assert.deepEqual(accepted.event, eventMessage.event);
assert.notEqual(accepted.event, eventMessage.event, 'clona JSON antes de entregarlo al mapeo');
assert.equal(inspectBridgeMessage(eventMessage, { origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 12 }).ok, false, 'rechaza requestId repetido dentro de la sesión');
assert.equal(inspectBridgeMessage({ ...eventMessage, sessionToken: 'wrong' }, { origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 12 }).ok, false, 'rechaza token de sesión incorrecto');
assert.equal(inspectBridgeMessage({ ...eventMessage, requestId: 'req-2' }, { origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 10 + 5 * 60_000 + 1 }).ok, false, 'rechaza la sesión vencida');
assert.equal(inspectBridgeMessage({ ...eventMessage, requestId: 'req-3', event: { note: 'x'.repeat(100_100) } }, { origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 12 }).ok, false, 'rechaza payload mayor a 100 KB');
const cyclic = {}; cyclic.self = cyclic;
assert.equal(inspectBridgeMessage({ ...eventMessage, requestId: 'req-4', event: cyclic }, { origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 12 }).ok, false, 'rechaza ciclos que no son JSON');
const unsafeKeys = JSON.parse('{"__proto__":{"admin":true}}');
assert.equal(inspectBridgeMessage({ ...eventMessage, requestId: 'req-5', event: unsafeKeys }, { origin: 'https://shop.example', sourceIsOpener: true, getProject, sessions, cryptoRef, now: 12 }).ok, false, 'rechaza claves de prototipo');

const listeners = new Map();
const replies = [];
const opener = { postMessage: (message, targetOrigin) => replies.push({ message, targetOrigin }) };
const fakeWindow = {
  opener,
  addEventListener: (type, handler) => listeners.set(type, handler),
  removeEventListener: type => listeners.delete(type)
};
const received = [];
const logs = [];
const cleanup = installWebBridge({
  windowRef: fakeWindow,
  getProject,
  onEvent: async (event, target) => { received.push({ event, target }); return { processed: true, sent: false, message: 'Sin impresora conectada.' }; },
  onLog: (message, kind) => logs.push({ message, kind })
});
const deliver = message => listeners.get('message')({ data: message, origin: 'https://shop.example', source: opener });
await deliver({ ...ping, sessionId: 'runtime-session' });
const ready = replies.at(-1);
assert.equal(ready.message.type, 'printlink:ready');
assert.equal(ready.targetOrigin, 'https://shop.example');
await deliver({ ...eventMessage, sessionId: 'runtime-session', sessionToken: ready.message.sessionToken, requestId: 'runtime-1' });
assert.equal(received.length, 1);
assert.equal(replies.at(-1).message.type, 'printlink:ack');
assert.equal(replies.at(-1).message.processed, true);
assert.equal(replies.at(-1).message.sent, false);
assert.equal(logs.at(-1).kind, 'ok');
cleanup();
assert.equal(listeners.size, 0, 'permite retirar el listener al cerrar');
console.log('OK: orígenes exactos, autorización local, handshake de sesión, anti-replay, payload seguro y acuse del puente web.');
