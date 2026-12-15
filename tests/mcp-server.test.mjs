import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const server = path.resolve(new URL('../mcp-server.js', import.meta.url).pathname);
function hash(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function fixture({ token = 'good', expiresAt = Date.now() + 60_000, printers = [] } = {}) { return { version: 1, project: { id: 'fixed', name: 'Demo', source: { type: 'rest', url: 'https://example.test/hook?token=do-not-leak&ok=1' }, mapping: { mode: 'visual', fields: [{ target: 'title', path: 'name', transform: 'text', fallback: '' }], script: '' }, template: '{{title}}', paperWidth: 80, printers, integration: { assistantGrants: [{ id: 'a', tokenHash: hash(token), createdAt: new Date().toISOString(), expiresAt }] } } }; }
async function start(project, access = 'good') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'printlink-mcp-')); const file = path.join(dir, 'project.json'); fs.writeFileSync(file, JSON.stringify(project));
  const child = spawn(process.execPath, [server], { env: { ...process.env, PRINTLINK_PROJECT_FILE: file, PRINTLINK_PROJECT_ID: 'fixed', PRINTLINK_ACCESS_CODE: access }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = ''; const waiting = []; child.stdout.setEncoding('utf8'); child.stdout.on('data', d => { buf += d; let n; while ((n = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, n); buf = buf.slice(n + 1); if (line) waiting.shift()?.(JSON.parse(line)); } });
  const request = (method, params = {}) => new Promise((resolve, reject) => { waiting.push(resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: Math.random(), method, params }) + '\n'); setTimeout(() => reject(new Error('timeout')), 2000); });
  return { child, file, request, cleanup: () => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
async function handshake(c) { const r = await c.request('initialize', { protocolVersion: '2024-11-05', capabilities: {} }); assert.equal(r.result.serverInfo.name, 'printlink-mcp'); c.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); }
function call(c, name, args = {}) { return c.request('tools/call', { name, arguments: args }); }

test('handshake, tools/list, redacción y acceso al proyecto fijo', async t => { const c = await start(fixture()); t.after(c.cleanup); await handshake(c); const list = await c.request('tools/list'); assert.equal(list.result.tools.length, 5); assert.deepEqual(list.result.tools.map(x => x.name), ['printlink_get_project', 'printlink_update_source', 'printlink_update_mapping', 'printlink_update_ticket', 'printlink_manage_printers']); const r = await call(c, 'printlink_get_project'); assert.equal(r.result.structuredContent.id, 'fixed'); assert.match(r.result.content[0].text, /REDACTED/); assert.doesNotMatch(r.result.content[0].text, /do-not-leak/); });

test('rechaza token incorrecto y grant expirado', async t => { for (const [project, access] of [[fixture(), 'wrong'], [fixture({ expiresAt: Date.now() - 1 }), 'good']]) { const c = await start(project, access); t.after(c.cleanup); await handshake(c); const r = await c.request('tools/list'); assert.equal(r.error.code, -32001); assert.match(r.error.message, /access code|expired/i); } });

test('persiste source, mapping, ticket y perfiles, preservando deviceId', async t => { const printers = [{ id: 'p1', name: 'Blue', type: 'bluetooth', deviceId: 'dev-1', enabled: true, profile: { service: '', characteristic: '', chunkSize: 20, baudRate: 9600 } }]; const c = await start(fixture({ printers })); t.after(c.cleanup); await handshake(c); assert.ok((await call(c, 'printlink_update_source', { type: 'sse', url: 'https://example.test/events', eventName: 'ticket', intervalMs: 500, emitInitial: true })).result); await call(c, 'printlink_update_mapping', { mapping: { mode: 'visual', fields: [{ target: 'title', path: 'name', transform: 'text', fallback: '' }], script: '' } }); await call(c, 'printlink_update_ticket', { template: 'A'.repeat(10), paperWidth: 58 }); await call(c, 'printlink_manage_printers', { action: 'update', id: 'p1', printer: { name: 'Blue 2', type: 'bluetooth', enabled: true, profile: { service: '', characteristic: '', chunkSize: 20, baudRate: 9600 } } }); const saved = JSON.parse(fs.readFileSync(c.file)); assert.equal(saved.project.source.type, 'sse'); assert.equal(saved.project.mapping.fields[0].path, 'name'); assert.equal(saved.project.paperWidth, 58); assert.equal(saved.project.printers[0].deviceId, 'dev-1'); });

test('rechaza entradas inválidas, secretos y más de 20 impresoras', async t => { const c = await start(fixture()); t.after(c.cleanup); await handshake(c); assert.equal((await call(c, 'printlink_update_ticket', { paperWidth: 57 })).error.code, -32602); assert.equal((await call(c, 'printlink_update_source', { type: 'websocket', url: 'https://bad.test' })).error.code, -32602); assert.equal((await call(c, 'printlink_manage_printers', { action: 'add', id: 'x', printer: { name: 'x', type: 'usb', password: 'no' } })).error.code, -32602); for (let i = 0; i < 20; i++) assert.ok((await call(c, 'printlink_manage_printers', { action: 'add', id: `p${i}`, printer: { name: `p${i}`, type: 'usb', enabled: true, profile: { service: '', characteristic: '', chunkSize: 20, baudRate: 9600 } } })).result); assert.equal((await call(c, 'printlink_manage_printers', { action: 'add', id: 'p20', printer: { name: 'p20', type: 'serial', enabled: true, profile: { service: '', characteristic: '', chunkSize: 20, baudRate: 9600 } } })).error.code, -32602); });


test('redacta access_key y key en URLs y rechaza nuevos parámetros sensibles', async t => {
  const project = fixture();
  project.project.source.url = 'https://example.test/hook?access_key=hide-me&key=hide-that&ok=1';
  const c = await start(project); t.after(c.cleanup); await handshake(c);
  const view = await call(c, 'printlink_get_project');
  assert.doesNotMatch(view.result.content[0].text, /hide-me|hide-that/);
  const redacted = JSON.parse(view.result.content[0].text);
  const url = new URL(redacted.source.url);
  assert.equal(url.searchParams.get('access_key'), '[REDACTED]');
  assert.equal(url.searchParams.get('key'), '[REDACTED]');
  const update = await call(c, 'printlink_update_source', { type: 'rest', url: 'https://example.test/orders?key=do-not-send' });
  assert.equal(update.error.code, -32602);
});
