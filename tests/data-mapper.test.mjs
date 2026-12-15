import assert from 'node:assert/strict';
import {
  applyVisualMapping,
  getPathValue,
  listSamplePaths,
  normalizeMapping
} from '../data-mapper.js';
import { ProjectManager } from '../project-manager.js';

const sample = {
  order: {
    id: 1048,
    customer: { name: '  Ana García  ' },
    items: [{ name: 'Café', quantity: 2 }],
    total: '125.50',
    status: ''
  },
  'a.b': 'clave con punto'
};

assert.equal(getPathValue(sample, 'order.customer.name'), '  Ana García  ');
assert.equal(getPathValue(sample, 'order.items[0].quantity'), 2);
assert.equal(getPathValue(sample, '["a.b"]'), 'clave con punto');
assert.equal(getPathValue(sample, 'order.__proto__'), undefined);
assert.equal(getPathValue(sample, 'order..id'), undefined);

const mapped = applyVisualMapping(sample, {
  fields: [
    { target: 'numero', path: 'order.id', transform: 'text' },
    { target: 'cliente', path: 'order.customer.name', transform: 'trim' },
    { target: 'total', path: 'order.total', transform: 'number' },
    { target: 'detalle', path: 'order.items[0].name', transform: 'uppercase' },
    { target: 'estado', path: 'order.status', transform: 'text', fallback: 'Pendiente' },
    { target: 'qr', path: 'order.missing', transform: 'text', fallback: 'https://ejemplo.com' }
  ]
});
assert.equal(mapped.numero, '1048');
assert.equal(mapped.cliente, 'Ana García');
assert.equal(mapped.total, 125.5);
assert.equal(mapped.detalle, 'CAFÉ');
assert.equal(mapped.estado, 'Pendiente');
assert.equal(mapped.qr, 'https://ejemplo.com');
assert.equal(mapped.order.id, 1048, 'el mapeo conserva los datos originales');

assert.deepEqual(listSamplePaths(sample).includes('order.items[0].quantity'), true);
assert.throws(() => normalizeMapping({ fields: [
  { target: 'numero', path: 'order.id' },
  { target: 'numero', path: 'order.total' }
] }), /repetido/);
assert.throws(() => normalizeMapping({ fields: [{ target: 'constructor', path: 'order.id' }] }), /nombre de salida/);
assert.throws(() => normalizeMapping({ fields: [{ target: 'numero', path: 'order..id' }] }), /ruta JSON/);
assert.throws(() => normalizeMapping({ mode: 'script', script: '   ' }), /Escribe un script/);
assert.throws(() => normalizeMapping({ mode: 'script', script: 'x'.repeat(12_001) }), /12,000/);
assert.throws(() => normalizeMapping({ fields: Array.from({ length: 41 }, (_, index) => ({ target: `f${index}`, path: 'order.id' })) }), /40 campos/);

const store = new Map();
let failStorageWrites = false;
globalThis.localStorage = {
  getItem(key) { return store.get(key) ?? null; },
  setItem(key, value) {
    if (failStorageWrites) { const error = new Error('quota'); error.name = 'QuotaExceededError'; throw error; }
    store.set(key, String(value));
  }
};
globalThis.location = { origin: 'https://printlink.example', pathname: '/index.html', search: '', hash: '' };
globalThis.history = { replaceState(_state, _title, url) { globalThis.location.search = new URL(url, globalThis.location.origin).search; } };

const manager = new ProjectManager();
const project = manager.upsert({
  name: 'Pedidos',
  source: { type: 'manual', url: '' },
  integration: { allowedOrigins: ['https://shop.example'] },
  template: '{{numero}}',
  mapping: { mode: 'visual', fields: [{ target: 'numero', path: 'order.id', transform: 'number', fallback: '' }] }
});
assert.equal(project.mapping.fields[0].path, 'order.id');
assert.deepEqual(project.integration.allowedOrigins, ['https://shop.example']);
const shareUrl = manager.makeShareUrl(project.id);
const encoded = new URL(shareUrl).searchParams.get('import');
const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - encoded.length % 4) % 4);
const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), char => char.charCodeAt(0))));
assert.equal(payload.project.mapping.fields[0].target, 'numero');
assert.equal(payload.project.integration, undefined, 'un enlace compartido no autoriza orígenes del dispositivo original');

store.set('printlink.projects.v1', JSON.stringify([{ name: 'Proyecto anterior', source: { type: 'manual' }, template: '{{titulo}}' }]));
const legacyManager = new ProjectManager();
assert.equal(legacyManager.list()[0].mapping.mode, 'visual', 'proyectos anteriores reciben un mapeo vacío por defecto');

const restProject = manager.upsert({
  name: 'REST inicial',
  source: { type: 'rest', url: 'https://api.example.test/events', intervalMs: 5000, emitInitial: true },
  template: '{{numero}}'
});
const namedSseProject = manager.upsert({
  name: 'SSE nombrado',
  source: { type: 'sse', url: 'https://api.example.test/stream', eventName: 'order.created' }
});
assert.equal(namedSseProject.source.eventName, 'order.created', 'conserva el nombre del evento SSE configurado');
assert.throws(() => manager.upsert({ name: 'SSE inválido', source: { type: 'sse', url: 'https://api.example.test/stream', eventName: 'order created' } }), /nombre del evento SSE/);
const loadedManager = new ProjectManager();
assert.equal(loadedManager.get(restProject.id).source.emitInitial, true, 'conserva la opción de procesar la primera respuesta REST');
assert.equal(loadedManager.get(restProject.id).updatedAt, restProject.updatedAt, 'conserva updatedAt al cargar');
assert.equal(loadedManager.get(namedSseProject.id).source.eventName, 'order.created', 'persiste el evento SSE al recargar');
const originalCreatedAt = project.createdAt;
const editedProject = manager.upsert({ ...project, name: 'Pedidos editado' });
assert.equal(editedProject.createdAt, originalCreatedAt, 'editar conserva la fecha de creación del proyecto');
assert.ok(Number.isFinite(Date.parse(editedProject.updatedAt)), 'editar guarda una fecha de actualización válida');
const idsBeforeFailedSave = manager.list().map(item => item.id);
failStorageWrites = true;
assert.throws(() => manager.upsert({ name: 'No debe persistir', source: { type: 'manual' } }), /No hay espacio disponible/);
failStorageWrites = false;
assert.deepEqual(manager.list().map(item => item.id), idsBeforeFailedSave, 'revierte el estado en memoria si falla la persistencia');

const apiKeyProject = manager.upsert({ name: 'URL protegida', source: { type: 'rest', url: 'https://api.example.test/events?X-Api-Key=secret' } });
assert.throws(() => manager.makeShareUrl(apiKeyProject.id), /parece secreto/, 'no comparte claves dentro de parámetros URL con nombres comunes');
const hashTokenProject = manager.upsert({ name: 'Token en fragmento', source: { type: 'rest', url: 'https://api.example.test/events#access_token=secret' } });
assert.throws(() => manager.makeShareUrl(hashTokenProject.id), /parece secreto/, 'también protege tokens en el fragmento URL');

store.set('printlink.projects.v1', JSON.stringify([
  { ...project, id: 'duplicate', createdAt: 'fecha inválida', updatedAt: 12 },
  { ...project, id: 'duplicate', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: {} }
]));
const repairedManager = new ProjectManager();
assert.equal(repairedManager.list().length, 2, 'conserva proyectos reparables aunque el almacenamiento estuviera inconsistente');
assert.notEqual(repairedManager.list()[0].id, repairedManager.list()[1].id, 'repara IDs duplicados');
assert.ok(repairedManager.list().every(item => Number.isFinite(Date.parse(item.createdAt)) && Number.isFinite(Date.parse(item.updatedAt))), 'normaliza fechas inválidas');
assert.equal(new ProjectManager().list().length, 2, 'persiste los datos reparados para las siguientes cargas');

store.clear();
location.search = new URL(shareUrl).search;
const importManager = new ProjectManager();
const imported = await importManager.importFromLocation();
assert.equal(imported.name, project.name, 'importa el proyecto compartido');
assert.notEqual(imported.id, project.id, 'la importación crea una copia independiente');
assert.equal(imported.mapping.fields[0].target, 'numero', 'la copia conserva su mapeo');
assert.deepEqual(imported.integration.allowedOrigins, [], 'la importación no hereda la allowlist local');
assert.equal(location.search, '', 'limpia el enlace de importación de la barra de direcciones');

console.log('OK: mapeo visual, validación, persistencia, compatibilidad de proyectos y enlaces.');
