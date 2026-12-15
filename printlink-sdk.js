(function (global) {
  'use strict';
  const VERSION = 1;
  const MAX_BYTES = 100_000;
  const pending = new Map();
  let popup = null;
  let popupUrl = '';
  let popupOrigin = '';

  function makeId() {
    if (global.crypto?.randomUUID) return global.crypto.randomUUID();
    if (!global.crypto?.getRandomValues) throw new Error('Este navegador no ofrece un generador seguro para PrintLink.');
    return [...global.crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  function checkedEvent(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('El evento debe ser un objeto JSON.');
    let serialized;
    try { serialized = JSON.stringify(event); } catch { throw new Error('El evento debe contener datos JSON, sin ciclos.'); }
    if (!serialized || new TextEncoder().encode(serialized).byteLength > MAX_BYTES) throw new Error('El evento supera el límite de 100 KB.');
    return JSON.parse(serialized);
  }
  function targetFrom(appUrl) {
    if (typeof appUrl !== 'string' || !appUrl.trim()) throw new Error('Indica la URL de PrintLink.');
    const url = new URL(appUrl, global.location.href);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase()) || url.hostname.toLowerCase().endsWith('.localhost');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('PrintLink debe abrirse desde HTTPS (o localhost durante desarrollo).');
    url.searchParams.delete('import');
    return { url: url.href, origin: url.origin };
  }
  function openPopup(url, origin, focus = true) {
    if (!popup || popup.closed || popupUrl !== url) {
      popup = global.open(url, 'printlink-web-bridge');
      popupUrl = url;
      popupOrigin = origin;
    } else if (focus) {
      popup.focus();
    }
    if (!popup) throw new Error('El navegador bloqueó la ventana de PrintLink. Permite las ventanas emergentes y vuelve a pulsar el botón.');
    return popup;
  }
  function stopRequest(request, error, result) {
    if (request.done) return;
    request.done = true;
    clearInterval(request.pingTimer);
    clearTimeout(request.timeoutTimer);
    pending.delete(request.requestId);
    if (error) request.reject(error);
    else request.resolve(result);
  }
  function sendReadyRequest(request, sessionToken) {
    if (request.done || request.sent || !sessionToken) return;
    request.sessionToken = sessionToken;
    request.sent = true;
    try {
      request.popup.postMessage({
        version: VERSION,
        type: 'printlink:event',
        projectId: request.projectId,
        sessionId: request.sessionId,
        sessionToken,
        requestId: request.requestId,
        event: request.event
      }, request.origin);
    } catch (error) { stopRequest(request, error); }
  }
  global.addEventListener('message', event => {
    if (!popup || event.source !== popup || event.origin !== popupOrigin) return;
    const message = event.data;
    if (!message || typeof message !== 'object' || message.version !== VERSION) return;
    if (message.type === 'printlink:ready') {
      for (const request of pending.values()) {
        if (request.projectId === message.projectId && request.sessionId === message.sessionId) sendReadyRequest(request, message.sessionToken);
      }
    } else if (message.type === 'printlink:ack' && typeof message.requestId === 'string') {
      const request = pending.get(message.requestId);
      if (!request) return;
      stopRequest(request, null, {
        ok: Boolean(message.ok),
        processed: Boolean(message.processed),
        sent: Boolean(message.sent),
        message: String(message.message || '')
      });
    }
  });

  global.PrintLink = Object.freeze({
    open({ appUrl } = {}) {
      if (!global.location?.origin || global.location.origin === 'null') throw new Error('PrintLink requiere un sitio web con origen seguro.');
      const target = targetFrom(appUrl);
      openPopup(target.url, target.origin);
      return { opened: true };
    },
    send({ appUrl, projectId, event, timeoutMs = 15_000, focus = true } = {}) {
      if (!global.location?.origin || global.location.origin === 'null') return Promise.reject(new Error('PrintLink requiere un sitio web con origen seguro.'));
      if (typeof projectId !== 'string' || !projectId || projectId.length > 120) return Promise.reject(new Error('Indica el ID de un proyecto PrintLink.'));
      let cleanEvent;
      let target;
      try {
        cleanEvent = checkedEvent(event);
        target = targetFrom(appUrl);
      } catch (error) { return Promise.reject(error); }
      let targetWindow;
      try { targetWindow = openPopup(target.url, target.origin, focus); }
      catch (error) { return Promise.reject(error); }
      const requestId = makeId();
      const sessionId = makeId();
      return new Promise((resolve, reject) => {
        const request = {
          requestId, sessionId, projectId, event: cleanEvent, origin: target.origin,
          popup: targetWindow, resolve, reject, done: false, sent: false,
          timeoutTimer: null, pingTimer: null
        };
        pending.set(requestId, request);
        const deadline = Math.min(60_000, Math.max(3_000, Number(timeoutMs) || 15_000));
        const ping = () => {
          if (request.done || request.sent) return;
          if (!request.popup || request.popup.closed) return stopRequest(request, new Error('La ventana de PrintLink se cerró antes de procesar el evento.'));
          try {
            request.popup.postMessage({ version: VERSION, type: 'printlink:ping', projectId, sessionId }, request.origin);
          } catch { /* Se repite el ping hasta que PrintLink termine de cargar. */ }
        };
        request.timeoutTimer = setTimeout(() => stopRequest(request, new Error('PrintLink no respondió. Comprueba que sigue abierto, que el origen está autorizado y que el navegador conserva window.opener.')), deadline);
        request.pingTimer = setInterval(ping, 250);
        ping();
      });
    }
  });
})(window);
