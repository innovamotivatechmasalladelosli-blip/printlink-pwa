import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectManager } from '../project-manager.js';

function withBrowserStorage(t) {
  const descriptors = Object.fromEntries(['localStorage', 'location'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  } });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://printlink.example', pathname: '/index.html', search: '', hash: '' } });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return new ProjectManager();
}

const grant = { id: 'grant-1', tokenHash: 'a'.repeat(64), createdAt: new Date().toISOString(), expiresAt: Date.now() + 60_000 };

test('el bundle MCP oculta secretos URL y el import conserva secretos locales del mismo origen', t => {
  const manager = withBrowserStorage(t);
  const project = manager.upsert({
    id: 'project-1', name: 'Pedidos', source: { type: 'rest', url: 'https://user:pass@api.example.test/v1?access_key=private&shop=one', intervalMs: 15_000 },
    mapping: { mode: 'visual', fields: [{ target: 'numero', path: 'id' }] }, template: '{{numero}}', paperWidth: 58,
    printers: [{ id: 'printer-1', type: 'bluetooth', name: 'Caja', deviceId: 'device-local', enabled: true }],
    integration: { assistantGrants: [grant] }
  });
  const bundle = manager.makeProjectBundle(project.id);
  const serialized = JSON.stringify(bundle);
  assert.doesNotMatch(serialized, /user:pass|access_key=private/);
  assert.match(serialized, /device-local/);
  assert.ok(serialized.includes(grant.tokenHash));

  bundle.project.source.url = 'https://api.example.test/v2?shop=two';
  bundle.project.template = 'Ticket actualizado';
  const imported = manager.importProjectBundle(bundle, project.id);
  const url = new URL(imported.source.url);
  assert.equal(url.pathname, '/v2');
  assert.equal(url.searchParams.get('shop'), 'two');
  assert.equal(url.searchParams.get('access_key'), 'private');
  assert.equal(url.username, 'user');
  assert.equal(url.password, 'pass');
  assert.equal(imported.template, 'Ticket actualizado');
  assert.equal(imported.printers[0].deviceId, 'device-local');
});

test('el enlace público para compartir no incluye impresoras ni grants locales', t => {
  const manager = withBrowserStorage(t);
  const project = manager.upsert({
    id: 'project-share', name: 'Compartible', source: { type: 'rest', url: 'https://api.example.test/orders', intervalMs: 15_000 },
    template: '{{numero}}', printers: [{ id: 'p', type: 'usb', name: 'No compartir', deviceId: 'local-id' }],
    integration: { allowedOrigins: ['https://shop.example'], assistantGrants: [grant] }
  });
  const url = new URL(manager.makeShareUrl(project.id));
  const decoded = JSON.parse(Buffer.from(url.searchParams.get('import').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  assert.equal(decoded.project.name, 'Compartible');
  assert.equal(decoded.project.source.url, 'https://api.example.test/orders');
  assert.equal('printers' in decoded.project, false);
  assert.equal('integration' in decoded.project, false);
});
