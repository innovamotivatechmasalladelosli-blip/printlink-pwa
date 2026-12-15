function parsePayload(data) {
  if (typeof data !== 'string') return data;
  try { return JSON.parse(data); } catch { return { message: data }; }
}

function signature(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

function rememberBounded(set, value) {
  set.add(value);
  if (set.size > 5_000) {
    let removed = 0;
    for (const entry of set) {
      set.delete(entry);
      removed += 1;
      if (removed >= 1_000) break;
    }
  }
}

export class ConnectorEngine {
  constructor({ onStatus = () => {}, onLog = () => {} } = {}) {
    this.onStatus = onStatus;
    this.onLog = onLog;
    this.running = new Map();
  }

  activeCount() { return this.running.size; }
  isRunning(id) { return this.running.has(id); }

  start(project, onEvent) {
    if (this.running.has(project.id)) return;
    const source = project.source;
    if (source.type === 'manual') throw new Error('Este proyecto recibe eventos JSON desde el panel manual; no inicia un conector automático.');
    const controller = { stop: null };
    this.running.set(project.id, controller);
    this.onStatus(project.id, 'connecting');
    this.onLog(`Conector iniciado: ${project.name} (${source.type.toUpperCase()}).`, 'ok');

    let eventQueue = Promise.resolve();
    const emit = payload => {
      const event = parsePayload(payload);
      this.onLog(`Evento recibido en ${project.name}.`, 'info');
      eventQueue = eventQueue.then(() => {
        if (this.running.get(project.id) !== controller) return;
        return onEvent(event, project);
      }).catch(error => {
        this.onLog(`Error al procesar evento de ${project.name}: ${error.message}`, 'error');
      });
      return eventQueue;
    };

    try {
      if (source.type === 'rest') controller.stop = this.startPolling(project, emit);
      else if (source.type === 'sse') controller.stop = this.startSse(project, emit);
      else if (source.type === 'websocket') controller.stop = this.startWebSocket(project, emit);
      else throw new Error('Tipo de origen no compatible.');
    } catch (error) {
      this.running.delete(project.id);
      this.onStatus(project.id, 'error');
      throw error;
    }
  }

  startPolling(project, emit) {
    const source = project.source;
    let timer = null;
    let stopped = false;
    let initialized = false;
    let lastValue = '';
    let requestController = null;
    const seenIds = new Set();
    const seenValues = new Set();
    const interval = Math.max(5_000, Number(project.source.intervalMs) || 15_000);

    const poll = async () => {
      if (stopped) return;
      requestController = new AbortController();
      const currentRequest = requestController;
      const timeout = setTimeout(() => currentRequest.abort(), 15_000);
      try {
        const response = await fetch(project.source.url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          signal: currentRequest.signal
        });
        if (stopped) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        if (stopped) return;
        this.onStatus(project.id, 'connected');

        if (!initialized) {
          initialized = true;
          if (Array.isArray(payload)) {
            for (const item of payload) {
              const id = this.itemId(item);
              const value = id ? '' : signature(item);
              const duplicate = id ? seenIds.has(id) : seenValues.has(value);
              if (!duplicate) {
                if (id) rememberBounded(seenIds, id);
                else rememberBounded(seenValues, value);
                if (source.emitInitial) await emit(item);
              }
              if (stopped) return;
            }
          } else {
            lastValue = signature(payload);
            if (source.emitInitial) await emit(payload);
            if (stopped) return;
          }
          if (!source.emitInitial) this.onLog(`Lectura inicial de ${project.name} usada como referencia; se omitió para evitar reimprimir datos previos.`, 'info');
          else this.onLog(`Primera respuesta de ${project.name} procesada por configuración.`, 'info');
          return;
        }

        if (Array.isArray(payload)) {
          for (const item of payload) {
            if (stopped) return;
            const id = this.itemId(item);
            if (id) {
              if (!seenIds.has(id)) {
                rememberBounded(seenIds, id);
                await emit(item);
              }
            } else {
              const value = signature(item);
              if (!seenValues.has(value)) {
                rememberBounded(seenValues, value);
                await emit(item);
              }
            }
          }
        } else if (signature(payload) !== lastValue) {
          if (stopped) return;
          lastValue = signature(payload);
          await emit(payload);
        }
      } catch (error) {
        if (!stopped) {
          const message = error.name === 'AbortError' ? 'tiempo de espera agotado (15 s)' : error.message;
          this.onStatus(project.id, 'error');
          this.onLog(`Error de consulta ${project.name}: ${message}. Revisa URL, CORS y disponibilidad.`, 'error');
        }
      } finally {
        clearTimeout(timeout);
        if (requestController === currentRequest) requestController = null;
        if (!stopped) timer = setTimeout(poll, interval);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      requestController?.abort();
    };
  }

  itemId(item) {
    if (!item || typeof item !== 'object') return '';
    const id = item.id ?? item.eventId ?? item.orderId ?? item.numero;
    return id == null ? '' : String(id);
  }

  startSse(project, emit) {
    if (!('EventSource' in globalThis)) throw new Error('Este navegador no soporta Server-Sent Events.');
    const stream = new EventSource(project.source.url);
    let stopped = false;
    stream.onopen = () => {
      if (stopped) return;
      this.onStatus(project.id, 'connected');
      this.onLog(`SSE conectado: ${project.name}.`, 'ok');
    };
    const handleMessage = event => { if (!stopped) void emit(event.data); };
    if (project.source.eventName && typeof stream.addEventListener === 'function') {
      stream.addEventListener(project.source.eventName, handleMessage);
    } else {
      stream.onmessage = handleMessage;
    }
    stream.onerror = () => {
      if (stopped) return;
      this.onStatus(project.id, 'reconnecting');
      this.onLog(`SSE sin respuesta estable: ${project.name}; EventSource puede reintentar automáticamente.`, 'error');
    };
    return () => { stopped = true; stream.close(); };
  }

  startWebSocket(project, emit) {
    if (!('WebSocket' in globalThis)) throw new Error('Este navegador no soporta WebSocket.');
    const socket = new WebSocket(project.source.url);
    let stopped = false;
    let finalized = false;
    const finish = (status, message, kind = 'info') => {
      if (stopped || finalized) return;
      finalized = true;
      this.running.delete(project.id);
      this.onStatus(project.id, status);
      this.onLog(message, kind);
    };
    socket.onopen = () => {
      if (stopped) return;
      this.onStatus(project.id, 'connected');
      this.onLog(`WebSocket conectado: ${project.name}.`, 'ok');
    };
    socket.onmessage = event => { if (!stopped) void emit(event.data); };
    socket.onerror = () => {
      if (!stopped) this.onStatus(project.id, 'error');
      this.onLog(`Error de WebSocket: ${project.name}.`, 'error');
    };
    socket.onclose = event => {
      finish('stopped', `WebSocket cerrado (${event.code}) · ${project.name}. ${event.reason || 'El flujo ya no está activo.'}`);
    };
    return () => {
      if (stopped) return;
      stopped = true;
      if (socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Conector detenido desde PrintLink');
    };
  }

  async probe(project) {
    const source = project.source;
    if (source.type === 'manual') throw new Error('El proyecto manual no tiene una URL que consultar.');
    if (source.type === 'rest') {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch(source.url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          signal: controller.signal
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        const itemCount = Array.isArray(payload) ? payload.length : 1;
        return `REST respondió HTTP ${response.status}; JSON válido (${itemCount} elemento${itemCount === 1 ? '' : 's'})`;
      } catch (error) {
        if (error.name === 'AbortError') throw new Error('la solicitud excedió 10 s');
        if (error instanceof TypeError) throw new Error('no se pudo leer la respuesta; revisa CORS, URL y certificado HTTPS');
        throw error;
      } finally { clearTimeout(timeout); }
    }
    if (source.type === 'sse') return this.probeSse(project);
    if (source.type === 'websocket') return this.probeWebSocket(project);
    throw new Error('Tipo de origen no compatible.');
  }

  probeSse(project) {
    if (!('EventSource' in globalThis)) return Promise.reject(new Error('Este navegador no soporta Server-Sent Events.'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const stream = new EventSource(project.source.url);
      const timer = setTimeout(() => finish(new Error('SSE no abrió conexión en 10 s.')), 10_000);
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stream.close();
        if (error) reject(error);
        else resolve('el servidor aceptó la conexión SSE');
      };
      stream.onopen = () => finish();
      stream.onerror = () => finish(new Error('SSE no pudo abrir la conexión; revisa URL, CORS y servidor.'));
    });
  }

  probeWebSocket(project) {
    if (!('WebSocket' in globalThis)) return Promise.reject(new Error('Este navegador no soporta WebSocket.'));
    return new Promise((resolve, reject) => {
      let settled = false;
      let socket;
      const timer = setTimeout(() => finish(new Error('WebSocket no abrió conexión en 10 s.')), 10_000);
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Prueba de conexión terminada');
        if (error) reject(error);
        else resolve('el servidor aceptó la conexión WebSocket');
      };
      try {
        socket = new WebSocket(project.source.url);
        socket.onopen = () => finish();
        socket.onerror = () => finish(new Error('WebSocket no pudo abrir la conexión; revisa URL, certificados y servidor.'));
      } catch (error) { finish(error); }
    });
  }

  stop(id) {
    const connection = this.running.get(id);
    if (!connection) return;
    connection.stop?.();
    this.running.delete(id);
    this.onStatus(id, 'stopped');
    this.onLog('Conector detenido.', 'info');
  }

  stopAll() { for (const id of [...this.running.keys()]) this.stop(id); }
}
