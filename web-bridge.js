export const WEB_BRIDGE_VERSION = 1;
export const WEB_BRIDGE_MAX_BYTES = 100_000;
const REQUEST_ID_PATTERN = /^[a-zA-Z0-9_-]{1,120}$/;
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,120}$/;
const SESSION_TTL_MS = 5 * 60_000;
const MAX_SESSIONS = 100;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function normalizeSiteOrigin(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 255 || text.includes('*')) throw new Error('Escribe un origen exacto, como https://tienda.ejemplo.com, sin ruta ni comodines.');
  let url;
  try { url = new URL(text); } catch { throw new Error(`Origen no válido: ${text}`); }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase()) || url.hostname.toLowerCase().endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost)) throw new Error('Los sitios deben usar HTTPS; HTTP solo se permite en localhost para desarrollo.');
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error('Escribe solo el origen (protocolo, dominio y puerto), sin ruta, parámetros ni credenciales.');
  return url.origin;
}

export function normalizeAllowedOrigins(input) {
  const values = Array.isArray(input) ? input : String(input ?? '').split(/[\n,]/);
  const origins = [];
  for (const value of values) {
    if (!String(value ?? '').trim()) continue;
    const origin = normalizeSiteOrigin(value);
    if (!origins.includes(origin)) origins.push(origin);
    if (origins.length > 10) throw new Error('Puedes autorizar hasta 10 orígenes por proyecto.');
  }
  return origins;
}

function safeJsonEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('El evento debe ser un objeto JSON.');
  let serialized;
  try { serialized = JSON.stringify(event); } catch { throw new Error('El evento debe contener únicamente datos JSON, sin ciclos ni valores especiales.'); }
  if (typeof serialized !== 'string' || new TextEncoder().encode(serialized).byteLength > WEB_BRIDGE_MAX_BYTES) throw new Error('El evento supera el límite de 100 KB.');
  let clone;
  try { clone = JSON.parse(serialized); } catch { throw new Error('El evento no es JSON válido.'); }
  let visited = 0;
  const inspect = (value, depth = 0) => {
    visited += 1;
    if (visited > 20_000 || depth > 30) throw new Error('El evento tiene demasiados elementos o niveles anidados.');
    if (typeof value === 'string' && value.length > 20_000) throw new Error('El evento contiene un texto demasiado largo.');
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.has(key)) throw new Error('El evento contiene una clave JSON no permitida.');
        inspect(child, depth + 1);
      }
    }
  };
  inspect(clone);
  return { serialized, clone };
}

function randomToken(cryptoRef = globalThis.crypto) {
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID();
  if (!cryptoRef?.getRandomValues) throw new Error('No hay un generador seguro disponible para la sesión web.');
  const bytes = cryptoRef.getRandomValues(new Uint8Array(16));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function inspectBridgeMessage(message, { origin, sourceIsOpener, getProject, sessions = new Map(), now = Date.now(), cryptoRef = globalThis.crypto } = {}) {
  if (!sourceIsOpener) return { ok: false, error: 'El mensaje no proviene de la ventana que abrió PrintLink.' };
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.version !== WEB_BRIDGE_VERSION) return { ok: false, error: 'Formato de mensaje no compatible.' };
  if (message.type !== 'printlink:ping' && message.type !== 'printlink:event') return { ok: false, error: 'Tipo de mensaje no compatible.' };
  if (typeof message.projectId !== 'string' || message.projectId.length > 120) return { ok: false, error: 'Falta el proyecto de destino.' };
  let sourceOrigin;
  try { sourceOrigin = normalizeSiteOrigin(origin); } catch { return { ok: false, error: 'El origen del sitio no es válido.' }; }
  if (sourceOrigin !== origin) return { ok: false, error: 'El origen del sitio no coincide con el origen autorizado.' };
  const project = getProject?.(message.projectId);
  if (!project) return { ok: false, error: 'No se encontró el proyecto de destino.' };
  if (!(project.integration?.allowedOrigins || []).includes(sourceOrigin)) return { ok: false, error: 'Este origen no está autorizado para el proyecto.' };
  if (typeof message.sessionId !== 'string' || !SESSION_ID_PATTERN.test(message.sessionId)) return { ok: false, error: 'La sesión web no es válida.' };
  const sessionKey = `${sourceOrigin}\u0000${project.id}\u0000${message.sessionId}`;
  if (message.type === 'printlink:ping') {
    const token = randomToken(cryptoRef);
    sessions.delete(sessionKey);
    sessions.set(sessionKey, { token, expiresAt: now + SESSION_TTL_MS, requestIds: new Set() });
    while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    return { ok: true, kind: 'ping', project, sessionId: message.sessionId, sessionToken: token };
  }
  if (typeof message.requestId !== 'string' || !REQUEST_ID_PATTERN.test(message.requestId)) return { ok: false, error: 'Identificador de solicitud no válido.' };
  const session = sessions.get(sessionKey);
  if (!session || session.expiresAt <= now || typeof message.sessionToken !== 'string' || message.sessionToken !== session.token) return { ok: false, error: 'La sesión web caducó o no se completó el intercambio inicial.' };
  if (session.requestIds.has(message.requestId)) return { ok: false, error: 'La solicitud ya fue recibida.' };
  let event;
  try { event = safeJsonEvent(message.event).clone; }
  catch (error) { return { ok: false, error: error.message }; }
  session.requestIds.add(message.requestId);
  return { ok: true, kind: 'event', project, event, requestId: message.requestId };
}

export function installWebBridge({ windowRef = globalThis.window, getProject, onEvent, onLog = () => {} } = {}) {
  if (!windowRef?.addEventListener) throw new Error('El navegador no permite recibir eventos web.');
  const sessions = new Map();
  const listener = async messageEvent => {
    const opener = windowRef.opener;
    const checked = inspectBridgeMessage(messageEvent.data, {
      origin: messageEvent.origin,
      sourceIsOpener: Boolean(opener && messageEvent.source === opener),
      getProject,
      sessions
    });
    if (!checked.ok) return;
    if (checked.kind === 'ping') {
      messageEvent.source.postMessage({ version: WEB_BRIDGE_VERSION, type: 'printlink:ready', projectId: checked.project.id, sessionId: checked.sessionId, sessionToken: checked.sessionToken }, messageEvent.origin);
      return;
    }
    let response;
    try {
      const result = await onEvent(checked.event, checked.project);
      response = {
        version: WEB_BRIDGE_VERSION,
        type: 'printlink:ack',
        requestId: checked.requestId,
        ok: Boolean(result?.processed),
        processed: Boolean(result?.processed),
        sent: Boolean(result?.sent),
        message: String(result?.message || '')
      };
      onLog(`Evento web ${response.processed ? 'procesado' : 'rechazado'} · ${checked.project.name}.`, response.processed ? 'ok' : 'error');
    } catch (error) {
      response = { version: WEB_BRIDGE_VERSION, type: 'printlink:ack', requestId: checked.requestId, ok: false, processed: false, sent: false, message: String(error?.message || 'No se pudo procesar el evento.') };
      onLog(`Error de integración web · ${checked.project.name}: ${response.message}`, 'error');
    }
    messageEvent.source.postMessage(response, messageEvent.origin);
  };
  windowRef.addEventListener('message', listener);
  return () => windowRef.removeEventListener('message', listener);
}
