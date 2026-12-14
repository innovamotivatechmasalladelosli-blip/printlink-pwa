function parsePayload(data) {
  if (typeof data !== 'string') return data;
  try { return JSON.parse(data); } catch { return { message: data }; }
}

function signature(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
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
    if (source.type === 'manual') throw new Error('Este proyecto está en modo manual; no tiene un conector automático.');
    const controller = { stop: null };
    this.running.set(project.id, controller);
    this.onStatus(project.id, 'running');
    this.onLog(`Conector iniciado: ${project.name} (${source.type.toUpperCase()}).`, 'ok');

    const emit = payload => {
      const event = parsePayload(payload);
      this.onLog(`Evento recibido en ${project.name}.`, 'info');
      onEvent(event, project);
    };

    try {
      if (source.type === 'rest') controller.stop = this.startPolling(project, emit);
      else if (source.type === 'sse') controller.stop = this.startSse(project, emit);
      else if (source.type === 'websocket') controller.stop = this.startWebSocket(project, emit);
      else throw new Error('Tipo de disparador no compatible.');
    } catch (error) {
      this.running.delete(project.id);
      this.onStatus(project.id, 'error');
      throw error;
    }
  }

  startPolling(project, emit) {
    let timer = null;
    let stopped = false;
    let initialized = false;
    let lastValue = '';
    const seenIds = new Set();
    const interval = Math.max(5000, Number(project.source.intervalMs) || 15000);

    const poll = async () => {
      if (stopped) return;
      try {
        const response = await fetch(project.source.url, { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        if (!initialized) {
          initialized = true;
          lastValue = signature(payload);
          if (Array.isArray(payload)) payload.forEach(item => { const id = this.itemId(item); if (id) seenIds.add(id); });
          this.onLog(`Lectura inicial completada para ${project.name}; se omite para evitar imprimir datos anteriores.`, 'info');
          return;
        }
        if (Array.isArray(payload)) {
          for (const item of payload) {
            const id = this.itemId(item);
            if (id && !seenIds.has(id)) { seenIds.add(id); emit(item); }
            else if (!id && signature(item) !== lastValue) { lastValue = signature(item); emit(item); }
          }
          if (seenIds.size > 1000) seenIds.clear();
        } else if (signature(payload) !== lastValue) {
          lastValue = signature(payload);
          emit(payload);
        }
      } catch (error) {
        this.onLog(`Error de consulta ${project.name}: ${error.message}. Revisa URL, CORS y disponibilidad.`, 'error');
      } finally {
        if (!stopped) timer = setTimeout(poll, interval);
      }
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }

  itemId(item) {
    if (!item || typeof item !== 'object') return '';
    const id = item.id ?? item.eventId ?? item.orderId ?? item.numero;
    return id == null ? '' : String(id);
  }

  startSse(project, emit) {
    if (!('EventSource' in globalThis)) throw new Error('Este navegador no soporta Server-Sent Events.');
    const stream = new EventSource(project.source.url);
    stream.onopen = () => this.onLog(`SSE conectado: ${project.name}.`, 'ok');
    stream.onmessage = event => emit(event.data);
    stream.onerror = () => this.onLog(`SSE reconectando: ${project.name}.`, 'error');
    return () => stream.close();
  }

  startWebSocket(project, emit) {
    if (!('WebSocket' in globalThis)) throw new Error('Este navegador no soporta WebSocket.');
    const socket = new WebSocket(project.source.url);
    socket.onopen = () => this.onLog(`WebSocket conectado: ${project.name}.`, 'ok');
    socket.onmessage = event => emit(event.data);
    socket.onerror = () => this.onLog(`Error de WebSocket: ${project.name}.`, 'error');
    socket.onclose = () => this.onLog(`WebSocket cerrado: ${project.name}.`, 'info');
    return () => socket.close(1000, 'Conector detenido desde PrintLink');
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
