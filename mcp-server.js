#!/usr/bin/env node
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { normalizeMapping } from './data-mapper.js';

const REQUIRED_ENV = ['PRINTLINK_PROJECT_FILE', 'PRINTLINK_PROJECT_ID', 'PRINTLINK_ACCESS_CODE'];
const SECRET_NAME = /(?:user|pass(?:word)?|query|token|secret|auth|api[-_]?key|access[-_]?key|^key$)/i;
const MAX_JSON = 100000;

function fail(message, code = -32602) { const e = new Error(message); e.code = code; throw e; }
function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function object(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }
function exactKeys(o, allowed) { return Object.keys(o).every(k => allowed.includes(k)); }
function sha256(value) { return crypto.createHash('sha256').update(value, 'utf8').digest(); }
function safeHashEqual(a, b) {
  try { const x = Buffer.from(String(a), 'hex'); const y = sha256(b); return x.length === y.length && crypto.timingSafeEqual(x, y); }
  catch { return false; }
}
function redactUrl(value) {
  if (typeof value !== 'string') return value;
  try {
    const u = new URL(value);
    u.username = '';
    u.password = '';
    for (const [key] of [...u.searchParams]) if (SECRET_NAME.test(key)) u.searchParams.set(key, '[REDACTED]');
    return u.toString();
  } catch { return value.replace(/([?&](?:user|pass(?:word)?|token|secret|auth|api[-_]?key)=[^&]*)/gi, '$1'.replace(/=.*/, '=[REDACTED]')); }
}
function redact(value, key = '') {
  if (key === 'tokenHash' || key === 'deviceId' || SECRET_NAME.test(key)) return '[REDACTED]';
  if (Array.isArray(value)) return value.map(v => redact(v));
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(k === 'url' ? redactUrl(v) : v, k)]));
  return value;
}

function envCheck() { for (const k of REQUIRED_ENV) if (!process.env[k]) throw new Error(`Missing required environment variable: ${k}`); }
function loadAuthorized() {
  envCheck();
  let doc;
  try { doc = JSON.parse(fs.readFileSync(process.env.PRINTLINK_PROJECT_FILE, 'utf8')); } catch { throw new Error('Project file is not readable JSON'); }
  if (!object(doc) || doc.version !== 1 || !object(doc.project) || doc.project.id !== process.env.PRINTLINK_PROJECT_ID) throw new Error('Project not found');
  const grants = doc.project.integration && Array.isArray(doc.project.integration.assistantGrants) ? doc.project.integration.assistantGrants : [];
  const now = Date.now();
  const valid = grants.some(g => {
    if (!object(g) || typeof g.id !== 'string' || typeof g.tokenHash !== 'string' || !Number.isFinite(g.expiresAt) || g.expiresAt <= now) return false;
    const created = Date.parse(g.createdAt);
    return Number.isFinite(created) && created <= now && g.expiresAt <= created + 24 * 60 * 60 * 1000 && safeHashEqual(g.tokenHash, process.env.PRINTLINK_ACCESS_CODE);
  });
  if (!valid) throw new Error('Invalid or expired access code');
  return doc;
}
function atomicWrite(file, doc) {
  const dir = path.dirname(file); const base = path.basename(file);
  const tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try { fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, file); }
  catch (e) { try { fs.unlinkSync(tmp); } catch {} throw new Error(`Could not persist project: ${e.message}`); }
}
function result(data) { return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }; }

const tools = [
  { name: 'printlink_get_project', description: 'Get the fixed PrintLink project configuration.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'printlink_update_source', description: 'Update the project source connector settings.', inputSchema: { type: 'object', properties: { type: { enum: ['rest', 'sse', 'manual', 'websocket'] }, url: { type: 'string', format: 'uri' }, eventName: { type: 'string', maxLength: 200 }, intervalMs: { type: 'integer', minimum: 100, maximum: 86400000 }, emitInitial: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'printlink_update_mapping', description: 'Replace the project mapping with a bounded JSON mapping.', inputSchema: { type: 'object', properties: { mapping: {} }, required: ['mapping'], additionalProperties: false } },
  { name: 'printlink_update_ticket', description: 'Update ticket template and paper width.', inputSchema: { type: 'object', properties: { template: { type: 'string', maxLength: 6000 }, paperWidth: { enum: [58, 80] } }, minProperties: 1, additionalProperties: false } },
  { name: 'printlink_manage_printers', description: 'Add, update, or remove a typed printer profile.', inputSchema: { type: 'object', properties: { action: { enum: ['add', 'update', 'remove'] }, id: { type: 'string', minLength: 1, maxLength: 100 }, printer: { type: 'object' } }, required: ['action', 'id'], additionalProperties: false } }
];
function assertArgs(args) { if (!object(args)) fail('Arguments must be a JSON object'); }
function validateSource(args) {
  const allowed = ['type', 'url', 'eventName', 'intervalMs', 'emitInitial']; if (!exactKeys(args, allowed)) fail('Invalid source fields');
  if (!['rest', 'sse', 'manual', 'websocket'].includes(args.type)) fail('type is required and must be rest, sse, manual, or websocket');
  if (args.type !== 'manual' && (typeof args.url !== 'string' || !args.url)) fail('A URL is required for this source type');
  if (own(args, 'url')) { if (typeof args.url !== 'string') fail('url must be a string'); let u; try { u = new URL(args.url); } catch { fail('url must be a valid URL'); } if (u.username || u.password) fail('Do not send source credentials through MCP; add them locally in PrintLink'); for (const key of u.searchParams.keys()) if (SECRET_NAME.test(key)) fail('Do not send secret query parameters through MCP; add them locally in PrintLink'); if (args.type === 'websocket' ? !['ws:', 'wss:'].includes(u.protocol) : !['http:', 'https:'].includes(u.protocol)) fail('URL protocol does not match source type'); }
  if (own(args, 'eventName') && (typeof args.eventName !== 'string' || args.eventName.length > 200)) fail('eventName must be a short string');
  if (own(args, 'intervalMs') && (!Number.isInteger(args.intervalMs) || args.intervalMs < 100 || args.intervalMs > 86400000)) fail('intervalMs must be 100..86400000');
  if (own(args, 'emitInitial') && typeof args.emitInitial !== 'boolean') fail('emitInitial must be boolean');
  if (args.type === 'manual' && own(args, 'url') && args.url) fail('manual source cannot have a URL');
  if (args.type === 'sse' && own(args, 'eventName') && !/^[A-Za-z0-9_.-]{1,80}$/.test(args.eventName || '') && args.eventName !== '') fail('invalid SSE eventName');
}
function jsonSize(v) { try { return Buffer.byteLength(JSON.stringify(v)); } catch { return Infinity; } }
function hasSecretKey(v) { return object(v) && Object.keys(v).some(k => SECRET_NAME.test(k) || hasSecretKey(v[k])); }
function printerProfile(p, id, existing = null) {
  if (!object(p) || !exactKeys(p, ['name', 'type', 'enabled', 'profile'])) fail('Invalid printer profile fields');
  if (typeof p.name !== 'string' || !p.name.trim() || p.name.length > 80) fail('printer name is required');
  if (!['bluetooth', 'usb', 'serial'].includes(p.type)) fail('printer type must be bluetooth, usb, or serial');
  if (own(p, 'enabled') && typeof p.enabled !== 'boolean') fail('enabled must be boolean');
  if (hasSecretKey(p)) fail('printer credentials are not accepted');
  const input = object(p.profile) ? p.profile : {};
  if (!exactKeys(input, ['service', 'characteristic', 'chunkSize', 'baudRate'])) fail('Invalid printer profile settings');
  const chunkSize = input.chunkSize ?? 20, baudRate = input.baudRate ?? 9600;
  if (![20, 64, 128, 182, 244].includes(chunkSize)) fail('invalid BLE chunkSize');
  if (![9600, 19200, 38400, 57600, 115200].includes(baudRate)) fail('invalid serial baudRate');
  const validUuid = value => value === '' || /^(?:[0-9a-f]{4}|[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value);
  if (typeof input.service !== 'string' || !validUuid(input.service) || typeof input.characteristic !== 'string' || !validUuid(input.characteristic)) fail('invalid BLE UUID');
  return { id, type: p.type, name: p.name.trim(), deviceId: existing?.deviceId || '', enabled: p.enabled !== false, profile: { service: input.service.toLowerCase(), characteristic: input.characteristic.toLowerCase(), chunkSize, baudRate } };
}
function callTool(name, args) {
  const doc = loadAuthorized(); const project = doc.project; assertArgs(args);
  if (name === 'printlink_get_project') { if (Object.keys(args).length) fail('get_project accepts no arguments'); return result(redact({ id: project.id, name: project.name, source: project.source, mapping: project.mapping, template: project.template, paperWidth: project.paperWidth, printers: project.printers || [] })); }
  if (name === 'printlink_update_source') { validateSource(args); const next = { ...(object(project.source) ? project.source : {}), ...args }; if (args.type === 'manual') { next.url = ''; next.eventName = ''; next.emitInitial = false; } project.source = next; atomicWrite(process.env.PRINTLINK_PROJECT_FILE, doc); return result({ source: redact(project.source) }); }
  if (name === 'printlink_update_mapping') { if (!own(args, 'mapping') || jsonSize(args.mapping) > MAX_JSON || !object(args.mapping)) fail('mapping must be a bounded JSON object'); try { project.mapping = normalizeMapping(args.mapping); } catch (e) { fail(`Invalid mapping: ${e.message}`); } atomicWrite(process.env.PRINTLINK_PROJECT_FILE, doc); return result({ mapping: redact(project.mapping) }); }
  if (name === 'printlink_update_ticket') { if (!exactKeys(args, ['template', 'paperWidth']) || !Object.keys(args).length) fail('Invalid ticket fields'); if (own(args, 'template') && (typeof args.template !== 'string' || args.template.length > 6000)) fail('template must be at most 6000 characters'); if (own(args, 'paperWidth') && ![58, 80].includes(args.paperWidth)) fail('paperWidth must be 58 or 80'); for (const k of Object.keys(args)) project[k] = args[k]; atomicWrite(process.env.PRINTLINK_PROJECT_FILE, doc); return result({ template: project.template, paperWidth: project.paperWidth }); }
  if (name === 'printlink_manage_printers') { if (!['add', 'update', 'remove'].includes(args.action) || typeof args.id !== 'string' || !args.id) fail('Invalid printer action or id'); if (!Array.isArray(project.printers)) project.printers = []; const i = project.printers.findIndex(p => p && p.id === args.id); if (args.action === 'remove') { if (Object.keys(args).length !== 2) fail('remove accepts only action and id'); if (i < 0) fail('printer not found'); project.printers.splice(i, 1); } else { if (!own(args, 'printer')) fail('printer profile is required'); if (args.action === 'add' && i >= 0) fail('printer already exists'); if (args.action === 'update' && i < 0) fail('printer not found'); const p = printerProfile(args.printer, args.id, i >= 0 ? project.printers[i] : null); if (args.action === 'add' && project.printers.length >= 20) fail('maximum of 20 printers'); if (i >= 0) project.printers[i] = p; else project.printers.push(p); } atomicWrite(process.env.PRINTLINK_PROJECT_FILE, doc); return result({ printers: redact(project.printers) }); }
  fail('Unknown tool', -32601);
}
function reply(id, body) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n'); }
function handle(msg) {
  if (!object(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') { if (msg && own(msg, 'id')) reply(msg.id, { error: { code: -32600, message: 'Invalid Request' } }); return; }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'ping') { if (own(msg, 'id')) reply(msg.id, { result: {} }); return; }
  if (msg.method === 'initialize') { if (own(msg, 'id')) reply(msg.id, { result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'printlink-mcp', version: '1.0.0' } } }); return; }
  try {
    if (msg.method === 'tools/list') { loadAuthorized(); if (own(msg, 'id')) reply(msg.id, { result: { tools } }); return; }
    if (msg.method === 'tools/call') { if (!object(msg.params) || typeof msg.params.name !== 'string') fail('tools/call requires name'); const r = callTool(msg.params.name, msg.params.arguments || {}); if (own(msg, 'id')) reply(msg.id, { result: r }); return; }
    if (own(msg, 'id')) reply(msg.id, { error: { code: -32601, message: 'Method not found' } });
  } catch (e) { if (own(msg, 'id')) reply(msg.id, { error: { code: e.code || -32001, message: e.message } }); }
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => { if (!line.trim()) return; try { handle(JSON.parse(line)); } catch { reply(null, { error: { code: -32700, message: 'Parse error' } }); } });
