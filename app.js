import { ProjectManager } from './project-manager.js';
import { ConnectorEngine } from './connector-engine.js';
import { PrinterDriver } from './printer-driver.js';
import { DocumentDesigner } from './document-designer.js';
import { applyMapping, DEFAULT_SAMPLE_JSON, DEFAULT_SCRIPT, listSamplePaths, normalizeMapping } from './data-mapper.js';
import { installWebBridge, normalizeAllowedOrigins } from './web-bridge.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const toastNode = $('#toast');
let toastTimer;
let editingId = null;
let integrationProjectId = null;
let rawBtActive = false;
let designer = null;
let eventsProcessed = 0;
let ticketsSent = 0;
const connectorStates = new Map();
let printQueue = Promise.resolve();
const STARTER_MAPPING = [
  { target: 'titulo', path: 'event.type' },
  { target: 'numero', path: 'event.order_number' },
  { target: 'fecha', path: 'created_at' },
  { target: 'detalle', path: 'event.items_summary' },
  { target: 'qr', path: 'event.qr' }
];

function toast(message) {
  toastNode.textContent = message;
  toastNode.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastNode.classList.remove('show'), 4200);
}

function log(message, kind = 'info') {
  const line = document.createElement('div');
  line.className = 'log-line';
  const time = document.createElement('span');
  time.className = 'log-time';
  time.textContent = new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const text = document.createElement('span');
  text.className = kind === 'ok' ? 'log-ok' : kind === 'error' ? 'log-error' : 'log-info';
  text.textContent = message;
  line.append(time, text);
  $('#console').prepend(line);
  while ($('#console').children.length > 120) $('#console').lastElementChild.remove();
}

function updateCounters() {
  $('#eventsCount').textContent = String(eventsProcessed);
  $('#printedCount').textContent = String(ticketsSent);
}

function projectConnectorStatus(project) {
  if (project.source.type === 'manual') return { key: 'manual', label: 'Entrada manual' };
  const state = connectorStates.get(project.id);
  const labels = {
    connecting: { key: 'connecting', label: 'Conectando' },
    connected: { key: 'connected', label: 'Origen conectado' },
    reconnecting: { key: 'reconnecting', label: 'Reconectando' },
    error: { key: 'error', label: 'Error del origen' }
  };
  if (labels[state]) return labels[state];
  return engine.isRunning(project.id)
    ? { key: 'running', label: 'Conector iniciado' }
    : { key: 'ready', label: 'Listo para conectar' };
}

function enqueuePrint(operation) {
  const destination = { mode: driver.mode, device: driver.device, characteristic: driver.characteristic };
  const task = printQueue.then(() => {
    if (driver.mode !== destination.mode || driver.device !== destination.device || driver.characteristic !== destination.characteristic) {
      throw new Error('La impresora cambió mientras el trabajo esperaba. Vuelve a enviarlo al destino correcto.');
    }
    return operation();
  });
  printQueue = task.catch(() => {});
  return task;
}

function setPrinterHeader(state, name) {
  const connected = state === 'connected';
  const selectedRawBt = state === 'rawbt';
  const text = connected ? `Impresora · ${name || 'Conectada'}` : selectedRawBt ? 'RawBT seleccionado' : 'Impresora desconectada';
  const pill = $('#printerStatusTop');
  const dot = document.createElement('i');
  dot.className = `status-dot ${connected ? 'good' : selectedRawBt ? 'warn' : 'neutral'}`;
  pill.replaceChildren(dot, document.createTextNode(text));
}

function updatePrinter(state, name) {
  const connected = state === 'connected';
  const selectedRawBt = state === 'rawbt';
  $('#deviceStatus').textContent = connected ? `Conectada: ${name}` : selectedRawBt ? 'RawBT seleccionado · pendiente de uso' : 'Sin conexión';
  const dot = $('#deviceDot');
  dot.className = `status-dot ${connected ? 'good' : selectedRawBt ? 'warn' : 'neutral'}`;
  rawBtActive = selectedRawBt;
  setPrinterHeader(state, name);
  $('#printerMetricFoot').textContent = connected ? `Enlace activo · ${name} · sin confirmación física` : selectedRawBt ? 'RawBT listo · confirma el traspaso en la app' : 'Sin destino de impresión conectado';
  if (designer) void designer.refreshPrinters();
}

const projectManager = new ProjectManager(() => renderProjects());
const driver = new PrinterDriver({ onStatus: updatePrinter });
const engine = new ConnectorEngine({
  onLog: (message, kind) => log(message, kind),
  onStatus: (id, status) => {
    if (status === 'stopped') connectorStates.delete(id);
    else connectorStates.set(id, status);
    updateConnectorSummary();
  }
});

installWebBridge({
  getProject: id => projectManager.get(id),
  onEvent: (event, project) => handleEvent(event, project),
  onLog: (message, kind) => log(message, kind)
});

function updateConnectorSummary() {
  const count = engine.activeCount();
  $('#activeCount').textContent = String(count);
  const badge = $('#connectorBadge');
  badge.textContent = count ? `${count} EN EJECUCIÓN` : 'DETENIDAS';
  badge.className = `metric-foot ${count ? 'good' : ''}`;
  const selected = projectManager.get($('#monitorProjectSelect').value);
  const isRunning = selected ? engine.isRunning(selected.id) : false;
  const connectButton = $('#connectSelectedBtn');
  connectButton.textContent = isRunning ? 'Detener fuente' : 'Conectar fuente';
  connectButton.classList.toggle('primary', !isRunning);
  connectButton.classList.toggle('danger', isRunning);
  connectButton.disabled = !selected || selected.source.type === 'manual';
  $('#probeSourceBtn').disabled = !selected || selected.source.type === 'manual';
  $('#manualEventBtn').disabled = !selected;
  const runningNames = projectManager.list().filter(project => engine.isRunning(project.id)).map(project => project.name);
  $('#sourceRuntime').textContent = runningNames.length ? `En ejecución: ${runningNames.join(', ')}` : 'Sin fuente activa.';
  $$('.project-row').forEach(row => {
    const button = row.querySelector('[data-action="run"]');
    const project = projectManager.get(row.dataset.id);
    const status = row.querySelector('.project-state');
    const currentStatus = project ? projectConnectorStatus(project) : null;
    if (button) button.textContent = engine.isRunning(row.dataset.id) ? '■ Detener' : project?.source.type === 'manual' ? 'Manual' : '▷ Conectar';
    if (button && project?.source.type === 'manual') button.disabled = true;
    if (status && currentStatus) {
      status.textContent = currentStatus.label;
      status.dataset.state = currentStatus.key;
    }
  });
}

function syncMonitorProjectOptions(projects = projectManager.list()) {
  const select = $('#monitorProjectSelect');
  const previous = select.value;
  const options = [new Option('Selecciona un proyecto…', '')];
  for (const project of projects) {
    const sourceName = project.source.type === 'manual' ? 'Manual' : project.source.type.toUpperCase();
    options.push(new Option(`${project.name} · ${sourceName}`, project.id));
  }
  select.replaceChildren(...options);
  select.value = projects.some(project => project.id === previous) ? previous : projects[0]?.id || '';
}

function renderProjects() {
  const projects = projectManager.list();
  const list = $('#projectList');
  list.replaceChildren();
  $('#projectCount').textContent = String(projects.length);
  $('#projectsBadge').textContent = `${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'}`;
  syncMonitorProjectOptions(projects);
  if (!projects.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const title = document.createElement('strong');
    title.textContent = 'Todavía no tienes proyectos';
    const description = document.createElement('p');
    description.textContent = 'Crea uno para conectar una API o empezar con un evento JSON manual. La configuración se guarda en este dispositivo.';
    const create = document.createElement('button');
    create.type = 'button';
    create.className = 'btn primary small';
    create.dataset.createProject = 'true';
    create.textContent = '＋ Crear mi primer proyecto';
    empty.append(title, description, create);
    list.append(empty);
    $('#ticketPreview').textContent = 'Guarda un proyecto para ver su estructura de impresión.';
    $('#previewDescription').textContent = 'Sin evento procesado.';
    updateConnectorSummary();
    return;
  }
  for (const project of projects) {
    const row = document.createElement('div');
    row.className = 'project-row';
    row.dataset.id = project.id;
    const info = document.createElement('div');
    info.className = 'project-info';
    const name = document.createElement('strong');
    name.textContent = project.name;
    const title = document.createElement('div');
    title.className = 'project-title-row';
    const type = document.createElement('span');
    type.className = `project-type type-${project.source.type}`;
    type.textContent = project.source.type === 'manual' ? 'Manual' : project.source.type.toUpperCase();
    title.append(name, type);
    const detail = document.createElement('small');
    detail.textContent = project.source.type === 'manual'
      ? 'Manual · recibe JSON desde este dispositivo'
      : `${project.source.type.toUpperCase()} · ${safeSourceLabel(project.source.url)}`;
    const meta = document.createElement('div');
    meta.className = 'project-meta';
    const status = document.createElement('span');
    const connectorStatus = projectConnectorStatus(project);
    status.className = 'project-state';
    status.dataset.state = connectorStatus.key;
    status.textContent = connectorStatus.label;
    meta.append(status);
    info.append(title, detail, meta);
    const actions = document.createElement('div');
    actions.className = 'project-actions';
    actions.append(
      actionButton(engine.isRunning(project.id) ? '■ Detener' : project.source.type === 'manual' ? 'Manual' : '▷ Conectar', 'run', project.id, 'small'),
      actionButton('Editar', 'edit', project.id, 'small')
    );
    const more = document.createElement('details');
    more.className = 'project-more';
    const moreSummary = document.createElement('summary');
    moreSummary.className = 'btn small project-more-trigger';
    moreSummary.textContent = 'Más';
    const moreMenu = document.createElement('div');
    moreMenu.className = 'project-more-menu';
    moreMenu.append(
      actionButton('Integrar sitio web', 'integration', project.id, 'small'),
      actionButton('Compartir', 'share', project.id, 'small'),
      actionButton('Duplicar', 'duplicate', project.id, 'small'),
      actionButton('Eliminar', 'delete', project.id, 'small danger')
    );
    more.append(moreSummary, moreMenu);
    actions.append(more);
    row.append(info, actions);
    list.append(row);
  }
  updateConnectorSummary();
  const active = projectManager.get($('#monitorProjectSelect').value) || projects[0];
  showPreview(active);
}

function actionButton(text, action, id, className = 'small') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `btn ${className}`;
  button.textContent = text;
  button.dataset.action = action;
  button.dataset.id = id;
  return button;
}

function nextCopyName(name, projects) {
  const existingNames = new Set(projects.map(project => project.name.toLocaleLowerCase('es-MX')));
  for (let copy = 1; copy < 10_000; copy += 1) {
    const suffix = copy === 1 ? ' (copia)' : ` (copia ${copy})`;
    const candidate = `${String(name).slice(0, 70 - suffix.length)}${suffix}`;
    if (!existingNames.has(candidate.toLocaleLowerCase('es-MX'))) return candidate;
  }
  throw new Error('No se pudo crear un nombre único para la copia.');
}

function safeSourceLabel(value) {
  try {
    const source = new URL(value);
    source.username = '';
    source.password = '';
    source.search = '';
    source.hash = '';
    return source.host + source.pathname;
  } catch { return 'URL configurada'; }
}

function textPreview(template, data = null) {
  return String(template).replace(/{{\s*([^{}]+)\s*}}/g, (_match, key) => {
    const value = data == null ? undefined : key.trim().split('.').reduce((current, prop) => current?.[prop], data);
    if (value == null) return `‹${key.trim()}›`;
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }).replace(/\[\/?(?:B|BIG|CENTER)\]/gi, '').replace(/\[QR:([\s\S]*?)\]/gi, 'QR ▦ $1').trim();
}

function showPreview(project, data = null) {
  $('#ticketPreview').textContent = textPreview(project.template, data);
  $('#previewDescription').textContent = data ? 'Datos del último evento procesado.' : 'Marcadores de plantilla; no son datos de un pedido real.';
}

designer = new DocumentDesigner({
  driver,
  onPrinterChange: updatePrinter,
  onTemplateChange: template => {
    const project = projectManager.get($('#monitorProjectSelect').value) || projectManager.list()[0];
    if (project) $('#ticketPreview').textContent = textPreview(template);
  },
  onPrint: () => printDesignerSample(),
  onLog: log,
  onToast: toast
});

function resetForm() {
  editingId = null;
  $('#projectForm').reset();
  $('#pollInterval').value = '15';
  $('#processInitialRead').checked = false;
  $('#editorTitle').textContent = 'Nuevo proyecto';
  syncTriggerFields();
  setMappingEditor({ mode: 'visual', fields: STARTER_MAPPING, script: DEFAULT_SCRIPT });
  designer.setTemplate($('#ticketTemplate').value);
}

function openProjectEditor(project = null) {
  switchTab('projects');
  $('.app').classList.add('project-editor-open');
  $('#projectsPageHead').hidden = true;
  $('#projectHome').hidden = true;
  $('#editorCard').hidden = false;
  if (project) fillForm(project);
  else {
    resetForm();
    $('#projectName').focus();
    $('#editorCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function closeProjectEditor() {
  resetForm();
  $('#editorCard').hidden = true;
  $('#projectHome').hidden = false;
  $('#projectsPageHead').hidden = false;
  $('.app').classList.remove('project-editor-open');
}

function syncTriggerFields() {
  const type = $('#triggerType').value;
  const manual = type === 'manual';
  $('#urlField').classList.toggle('hidden', manual);
  $('#intervalField').classList.toggle('hidden', type !== 'rest');
  $('#restInitialField').classList.toggle('hidden', type !== 'rest');
  $('#sseEventField').classList.toggle('hidden', type !== 'sse');
  $('#sourceUrl').required = !manual;
}

function fillForm(project) {
  editingId = project.id;
  $('#editorTitle').textContent = 'Editar proyecto';
  $('#projectName').value = project.name;
  $('#triggerType').value = project.source.type;
  $('#sseEventName').value = project.source.eventName || '';
  $('#sourceUrl').value = project.source.url;
  $('#pollInterval').value = String(Math.max(5, Math.round(project.source.intervalMs / 1000)));
  $('#processInitialRead').checked = Boolean(project.source.emitInitial);
  $('#ticketTemplate').value = project.template;
  designer.setTemplate(project.template);
  setMappingEditor(project.mapping);
  syncTriggerFields();
  $('#editorCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function mappingField(labelText, control) {
  const label = document.createElement('label');
  label.textContent = labelText;
  label.append(control);
  return label;
}

function addMappingRow(field = {}) {
  $('#mappingRows').querySelector('.mapping-empty')?.remove();
  const row = document.createElement('div');
  row.className = 'mapping-row';
  const target = document.createElement('input');
  target.className = 'mapping-target';
  target.value = field.target || '';
  target.placeholder = 'ej. numero';
  target.maxLength = 40;
  target.autocomplete = 'off';
  const path = document.createElement('input');
  path.className = 'mapping-path';
  path.value = field.path || '';
  path.placeholder = 'ej. order.id';
  path.maxLength = 240;
  path.autocomplete = 'off';
  path.setAttribute('list', 'mappingPathSuggestions');
  const transform = document.createElement('select');
  transform.className = 'mapping-transform';
  for (const [value, label] of [['text', 'Texto'], ['trim', 'Quitar espacios'], ['uppercase', 'Mayúsculas'], ['lowercase', 'Minúsculas'], ['number', 'Número'], ['date', 'Fecha local'], ['json', 'JSON']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    transform.append(option);
  }
  transform.value = field.transform || 'text';
  const fallback = document.createElement('input');
  fallback.className = 'mapping-fallback';
  fallback.value = field.fallback || '';
  fallback.placeholder = 'opcional';
  fallback.maxLength = 1000;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'btn small mapping-remove';
  remove.textContent = 'Quitar';
  remove.setAttribute('aria-label', 'Quitar este campo del mapeo');
  remove.addEventListener('click', () => {
    row.remove();
    if (!$('#mappingRows').querySelector('.mapping-row')) renderMappingRows();
  });
  row.append(mappingField('Variable del ticket', target), mappingField('Ruta JSON de origen', path), mappingField('Transformación', transform), mappingField('Valor por defecto', fallback), remove);
  $('#mappingRows').append(row);
}

function renderMappingRows(fields = []) {
  const container = $('#mappingRows');
  container.replaceChildren();
  if (!fields.length) {
    const empty = document.createElement('div');
    empty.className = 'mapping-empty';
    empty.textContent = 'Aún no hay campos. Añade filas para extraer variables del JSON.';
    container.append(empty);
    return;
  }
  fields.forEach(addMappingRow);
}

function refreshMappingSuggestions() {
  const suggestions = $('#mappingPathSuggestions');
  suggestions.replaceChildren();
  try {
    for (const path of listSamplePaths(JSON.parse($('#mappingSample').value))) {
      const option = document.createElement('option');
      option.value = path;
      suggestions.append(option);
    }
  } catch { /* El JSON incompleto se reporta al probar el mapeo. */ }
}

function syncMappingMode() {
  const scriptMode = $('#mappingMode').value === 'script';
  $('#mappingVisualPanel').hidden = scriptMode;
  $('#mappingScriptPanel').hidden = !scriptMode;
}

function setMappingEditor(input = {}) {
  const mapping = normalizeMapping({ ...input, script: input.script || DEFAULT_SCRIPT });
  $('#mappingMode').value = mapping.mode;
  $('#mappingScript').value = mapping.script || DEFAULT_SCRIPT;
  $('#mappingSample').value = DEFAULT_SAMPLE_JSON;
  renderMappingRows(mapping.fields);
  syncMappingMode();
  refreshMappingSuggestions();
  $('#mappingPreview').textContent = 'La salida del diagnóstico aparecerá aquí.';
  $('#mappingPreview').classList.remove('error');
}

function readMappingForm() {
  const fields = [...$('#mappingRows').querySelectorAll('.mapping-row')].map(row => ({
    target: row.querySelector('.mapping-target').value,
    path: row.querySelector('.mapping-path').value,
    transform: row.querySelector('.mapping-transform').value,
    fallback: row.querySelector('.mapping-fallback').value
  }));
  return normalizeMapping({ mode: $('#mappingMode').value, fields, script: $('#mappingScript').value });
}

async function testMapping() {
  const button = $('#testMappingBtn');
  button.disabled = true;
  $('#mappingPreview').classList.remove('error');
  try {
    const sample = JSON.parse($('#mappingSample').value);
    const result = await applyMapping(sample, readMappingForm());
    $('#mappingPreview').textContent = JSON.stringify(result, null, 2);
  } catch (error) {
    $('#mappingPreview').textContent = error.message;
    $('#mappingPreview').classList.add('error');
  } finally { button.disabled = false; }
}

function dataForEvent(event) {
  if (event && typeof event === 'object' && !Array.isArray(event)) return { ...event, fecha: event.fecha || event.date || new Date().toLocaleString('es-MX') };
  return { titulo: String(event ?? 'Evento recibido'), numero: '—', fecha: new Date().toLocaleString('es-MX'), detalle: '', qr: '' };
}

async function handleEvent(event, project, { allowRawBt = false } = {}) {
  let mappedEvent;
  try { mappedEvent = await applyMapping(event, project.mapping); }
  catch (error) { log(`Error de mapeo en ${project.name}: ${error.message}`, 'error'); return { processed: false, sent: false, message: error.message }; }
  const data = dataForEvent(mappedEvent);
  eventsProcessed += 1;
  updateCounters();
  showPreview(project, data);
  const rawBtAllowedHere = allowRawBt && rawBtActive;
  if (!driver.connected && !rawBtAllowedHere) {
    log(`Evento de ${project.name} procesado; no se imprimió porque no hay impresora conectada.`, 'info');
    return { processed: true, sent: false, message: 'Evento procesado; conecta una impresora en PrintLink para enviar el ticket.' };
  }
  try {
    if (rawBtAllowedHere) {
      log(`Solicitud de traspaso a RawBT iniciada para ${project.name}; confirma el resultado en RawBT.`, 'info');
      await enqueuePrint(() => driver.printViaRawBT(project.template, data));
      return { processed: true, sent: false, message: 'Traspaso iniciado en RawBT; confirma la recepción en esa app.' };
    }
    await enqueuePrint(() => driver.print(project.template, data));
    ticketsSent += 1;
    updateCounters();
    log(`El transporte ${driver.name} aceptó el envío de ${project.name}; no confirma la impresión física.`, 'ok');
    return { processed: true, sent: true, message: 'El transporte aceptó el envío; PrintLink no confirma la impresión física.' };
  } catch (error) {
    log(`Error de impresión: ${error.message}`, 'error');
    toast(error.message);
    return { processed: true, sent: false, message: error.message };
  }
}

function switchTab(tab) {
  $$('.nav button').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  $$('.section').forEach(section => section.classList.toggle('active', section.id === `tab-${tab}`));
}

$$('.nav button').forEach(button => button.addEventListener('click', () => switchTab(button.dataset.tab)));
$('#triggerType').addEventListener('change', syncTriggerFields);
$('#mappingMode').addEventListener('change', syncMappingMode);
$('#addMappingRowBtn').addEventListener('click', () => addMappingRow());
$('#mappingSample').addEventListener('input', refreshMappingSuggestions);
$('#testMappingBtn').addEventListener('click', testMapping);
$('#resetMappingSampleBtn').addEventListener('click', () => { $('#mappingSample').value = DEFAULT_SAMPLE_JSON; refreshMappingSuggestions(); });
$('#monitorProjectSelect').addEventListener('change', () => {
  const project = projectManager.get($('#monitorProjectSelect').value);
  if (project) showPreview(project);
  updateConnectorSummary();
});
$('#connectSelectedBtn').addEventListener('click', () => {
  const project = projectManager.get($('#monitorProjectSelect').value);
  if (!project) return toast('Selecciona un proyecto primero.');
  if (project.source.type === 'manual') return toast('El proyecto manual recibe JSON desde el panel de entrada.');
  if (engine.isRunning(project.id)) engine.stop(project.id);
  else {
    try { engine.start(project, payload => handleEvent(payload, project)); }
    catch (error) { toast(error.message); }
  }
  updateConnectorSummary();
});
$('#probeSourceBtn').addEventListener('click', async () => {
  const project = projectManager.get($('#monitorProjectSelect').value);
  if (!project) return toast('Selecciona un proyecto primero.');
  if (project.source.type === 'manual') return toast('La entrada manual no requiere conexión a una fuente.');
  const button = $('#probeSourceBtn');
  button.disabled = true;
  button.textContent = 'Probando…';
  try {
    const result = await engine.probe(project);
    log(`Prueba de origen correcta · ${project.name}: ${result}.`, 'ok');
    toast(`Origen accesible: ${result}`);
  } catch (error) {
    log(`Prueba de origen fallida · ${project.name}: ${error.message}`, 'error');
    toast(`No se pudo verificar el origen: ${error.message}`);
  } finally { button.textContent = 'Probar origen'; updateConnectorSummary(); }
});
$('#manualEventBtn').addEventListener('click', async () => {
  const project = projectManager.get($('#monitorProjectSelect').value);
  if (!project) return toast('Selecciona o crea un proyecto para procesar el JSON.');
  const text = $('#manualEventJson').value.trim();
  if (!text) return toast('Pega el JSON del evento antes de procesarlo.');
  let payload;
  try { payload = JSON.parse(text); }
  catch (error) { return toast(`JSON inválido: ${error.message}`); }
  await handleEvent(payload, project, { allowRawBt: true });
});
$('#projectForm').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const wasRunning = editingId && engine.isRunning(editingId);
    const project = projectManager.upsert({
      id: editingId || undefined,
      name: $('#projectName').value,
      source: {
        type: $('#triggerType').value,
        eventName: $('#triggerType').value === 'sse' ? $('#sseEventName').value : '',
        url: $('#triggerType').value === 'manual' ? '' : $('#sourceUrl').value,
        intervalMs: Number($('#pollInterval').value) * 1000,
        emitInitial: $('#processInitialRead').checked
      },
      mapping: readMappingForm(),
      template: $('#ticketTemplate').value,
      integration: projectManager.get(editingId)?.integration
    });
    if (wasRunning) {
      engine.stop(project.id);
      log(`Conector detenido para aplicar los cambios de ${project.name}. Vuelve a conectarlo.`, 'info');
    }
    connectorStates.delete(project.id);
    $('#monitorProjectSelect').value = project.id;
    log(`Proyecto guardado localmente: ${project.name}.`, 'ok');
    showPreview(project);
    closeProjectEditor();
    updateConnectorSummary();
    toast('Proyecto guardado en este dispositivo.');
  } catch (error) { toast(error.message); }
});
$('#cancelEditBtn').addEventListener('click', closeProjectEditor);
$('#projectsBackBtn').addEventListener('click', closeProjectEditor);
$('#newProjectBtn').addEventListener('click', () => openProjectEditor());

function integrationAppUrl() {
  const url = new URL('./', location.href);
  url.search = '';
  url.hash = '';
  return url.href;
}

function refreshIntegrationArtifacts(project) {
  const appUrl = integrationAppUrl();
  const sdkUrl = new URL('printlink-sdk.js', appUrl).href;
  const code = [
    `<script src="${sdkUrl}"></script>`,
    '<script>',
    '(() => {',
    "  const button = document.querySelector('#print-ticket');",
    "  if (!button) throw new Error('No se encontró el botón #print-ticket.');",
    '  let pending = false;',
    "  button.addEventListener('click', async () => {",
    '    if (pending) return;',
    '    pending = true;',
    '    const wasDisabled = button.disabled;',
    '    button.disabled = true;',
    '    try {',
    '      const currentOrder = getCurrentOrder(); // Conectar con los datos reales de este sitio.',
    '      const result = await window.PrintLink.send({',
    `        appUrl: ${JSON.stringify(appUrl)},`,
    `        projectId: ${JSON.stringify(project.id)},`,
    '        event: { order: currentOrder }',
    '      });',
    "      if (!result.processed) throw new Error(result.message || 'PrintLink no procesó el evento.');",
    '      if (!result.sent) console.info(result.message); // El evento se procesó, pero no se envió a impresora.',
    '    } catch (error) {',
    "      console.error('No se pudo enviar el ticket a PrintLink:', error);",
    '      // Muestra el error en la interfaz del sitio.',
    '    } finally {',
    '      pending = false;',
    '      button.disabled = wasDisabled;',
    '    }',
    '  });',
    '})();',
    '</script>'
  ].join('\n');
  const origins = project.integration?.allowedOrigins || [];
  const prompt = `Prompt para Antigravity, Claude Code o ChatGPT/Codex (OpenAI): implementa la integración de este sitio con PrintLink usando el SDK oficial ${sdkUrl}. Proyecto PrintLink: ${project.name} (ID ${project.id}). La URL de la app es ${appUrl}. Origen(es) que deben autorizarse dentro de PrintLink: ${origins.length ? origins.join(', ') : '[agregar aquí el origen HTTPS exacto de este sitio]'}.\n\nInspecciona cómo se generan o reciben pedidos en el sitio. Si existe un botón para generar/entregar el ticket, conecta su clic al objeto real del pedido y llama a window.PrintLink.send({ appUrl: ${JSON.stringify(appUrl)}, projectId: ${JSON.stringify(project.id)}, event: { order: <pedido actual> } }). Si el sitio ya emite un evento real de pedido, conecta ese evento existente sin inventar nombres ni interceptar APIs: añade un botón explícito de “Abrir PrintLink” cuyo clic llame a window.PrintLink.open({ appUrl: ${JSON.stringify(appUrl)} }), y desde el listener del evento llama a send con el payload variable y focus: false. Mantén PrintLink abierto en esa ventana y conecta allí la impresora; el navegador puede bloquear ventanas abiertas desde eventos automáticos. Evita tickets duplicados desactivando el botón mientras una promesa está pendiente y restableciendo su estado anterior en finally. Conserva el flujo actual del sitio, no hardcodees datos de ejemplo, no añadas backend/webhook y muestra errores al usuario. Envía solo los campos necesarios para el mapeo; no mandes claves ni secretos. Un resultado sent=true significa que el transporte aceptó los datos, no confirma impresión física.`;
  $('#integrationCode').value = code;
  $('#integrationPrompt').value = prompt;
  $('#integrationStatus').textContent = origins.length
    ? `Orígenes guardados: ${origins.join(', ')}`
    : 'Primero agrega y guarda el origen HTTPS exacto del sitio; mientras no esté autorizado PrintLink rechazará sus eventos.';
}

function openIntegrationDialog(project) {
  integrationProjectId = project.id;
  $('#integrationProjectName').textContent = project.name;
  $('#integrationOrigins').value = (project.integration?.allowedOrigins || []).join('\n');
  refreshIntegrationArtifacts(project);
  $('#integrationDialog').showModal();
}

async function copyIntegrationText(selector) {
  const field = $(selector);
  try {
    await navigator.clipboard.writeText(field.value);
    toast('Contenido copiado.');
  } catch {
    field.focus();
    field.select();
    toast('Seleccioné el contenido; cópialo desde el portapapeles del dispositivo.');
  }
}

$('#integrationSaveBtn').addEventListener('click', () => {
  const current = projectManager.get(integrationProjectId);
  if (!current) return toast('No se encontró el proyecto de integración.');
  try {
    const project = projectManager.upsert({
      ...current,
      integration: { allowedOrigins: normalizeAllowedOrigins($('#integrationOrigins').value) }
    });
    $('#integrationOrigins').value = project.integration.allowedOrigins.join('\n');
    refreshIntegrationArtifacts(project);
    log(`Orígenes de integración web guardados para ${project.name}.`, 'ok');
    toast('Autorización web guardada en este dispositivo.');
  } catch (error) {
    $('#integrationStatus').textContent = error.message;
    toast(error.message);
  }
});
$('#copyIntegrationCodeBtn').addEventListener('click', () => copyIntegrationText('#integrationCode'));
$('#copyIntegrationPromptBtn').addEventListener('click', () => copyIntegrationText('#integrationPrompt'));
$('#integrationCloseBtn').addEventListener('click', () => $('#integrationDialog').close());
$('#integrationDialog').addEventListener('click', event => {
  if (event.target === $('#integrationDialog')) $('#integrationDialog').close();
});

$('#projectList').addEventListener('click', async event => {
  if (event.target.closest('[data-create-project]')) return openProjectEditor();
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  const project = projectManager.get(id);
  if (!project) return;
  button.closest('.project-more')?.removeAttribute('open');
  if (action === 'edit') openProjectEditor(project);
  if (action === 'integration') openIntegrationDialog(project);
  if (action === 'duplicate') {
    try {
      const copy = projectManager.upsert({
        name: nextCopyName(project.name, projectManager.list()),
        source: project.source,
        mapping: project.mapping,
        template: project.template
      });
      log(`Proyecto duplicado: ${copy.name}. La copia quedó desconectada.`, 'ok');
      toast('Copia creada. Revisa su origen antes de conectarla.');
    } catch (error) { toast(error.message); }
  }
  if (action === 'delete') {
    if (!window.confirm(`¿Eliminar el proyecto “${project.name}” de este dispositivo?`)) return;
    try {
      engine.stop(id);
      connectorStates.delete(id);
      projectManager.remove(id);
      log(`Proyecto eliminado: ${project.name}.`, 'info');
    } catch (error) { toast(error.message); }
  }
  if (action === 'run') {
    if (project.source.type === 'manual') return toast('Los proyectos manuales reciben JSON desde el panel de entrada.');
    if (engine.isRunning(id)) engine.stop(id);
    else {
      try { engine.start(project, payload => handleEvent(payload, project)); }
      catch (error) { toast(error.message); }
    }
    updateConnectorSummary();
  }
  if (action === 'share') {
    try {
      const link = projectManager.makeShareUrl(id);
      if (navigator.share) {
        await navigator.share({ title: `${project.name} · PrintLink`, text: 'Importa una copia de esta configuración de proyecto.', url: link });
        toast('Enlace listo para compartir.');
      } else {
        await navigator.clipboard.writeText(link);
        toast('Enlace de importación copiado al portapapeles.');
      }
      log(`Enlace de importación creado para ${project.name}.`, 'ok');
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') toast(navigator.share ? 'El navegador no permitió abrir el menú para compartir.' : 'El navegador no permitió copiar. Revisa el permiso del portapapeles.');
      else toast(error.message);
    }
  }
});

async function printSample() {
  const sample = { titulo: 'PrintLink · Prueba', numero: 'PRUEBA', fecha: new Date().toLocaleString('es-MX'), detalle: 'Prueba ESC/POS solicitada por el usuario', qr: '' };
  const template = '[CENTER][BIG]PrintLink[/BIG][/CENTER]\nPrueba de impresión\n{{fecha}}\n\n\n';
  try {
    if (rawBtActive) {
      log('Solicitud de traspaso de prueba a RawBT iniciada; confirma el resultado en la app.', 'info');
      await enqueuePrint(() => driver.printViaRawBT(template, sample));
      return;
    }
    await enqueuePrint(() => driver.print(template, sample));
    ticketsSent += 1;
    updateCounters();
    log('El transporte aceptó los datos de prueba; la impresión física no está confirmada.', 'ok');
    toast('Datos aceptados por el transporte; impresión física sin confirmar.');
  } catch (error) { log(`Prueba de impresión fallida: ${error.message}`, 'error'); toast(error.message); }
}

async function printDesignerSample() {
  const sample = { titulo: 'Pedido de ejemplo', numero: 'PRUEBA', fecha: new Date().toLocaleString('es-MX'), detalle: 'Prueba de diseño ESC/POS', qr: '' };
  try {
    if (rawBtActive) {
      log('Solicitud de traspaso del diseñador a RawBT iniciada; confirma el resultado en la app.', 'info');
      await enqueuePrint(() => driver.printViaRawBT($('#ticketTemplate').value, sample));
      return;
    }
    await enqueuePrint(() => driver.print($('#ticketTemplate').value, sample));
    ticketsSent += 1;
    updateCounters();
    log(`El transporte ${driver.name} aceptó la prueba de diseño; impresión física sin confirmar.`, 'ok');
    toast('Datos de prueba aceptados por el transporte.');
  } catch (error) { log(`Prueba de impresión fallida: ${error.message}`, 'error'); toast(error.message); }
}
$('#quickPrintBtn').addEventListener('click', printSample);
$('#printDeviceTestBtn').addEventListener('click', printSample);
$('#clearLogBtn').addEventListener('click', () => $('#console').replaceChildren());
$('#bluetoothBtn').addEventListener('click', async () => {
  try { const name = await driver.connectBluetooth(); toast(`Enlace Bluetooth abierto: ${name}`); log(`Bluetooth conectado: ${name}. Haz una prueba de impresión para validar el protocolo.`, 'ok'); }
  catch (error) { log(`Conexión Bluetooth fallida: ${error.message}`, 'error'); toast(error.message); }
});
$('#usbBtn').addEventListener('click', async () => {
  try { const name = await driver.connectUsb(); toast(`Enlace USB abierto: ${name}`); log(`USB conectado: ${name}. Haz una prueba de impresión para validar el protocolo.`, 'ok'); }
  catch (error) { log(`Conexión USB fallida: ${error.message}`, 'error'); toast(error.message); }
});
$('#serialBtn').addEventListener('click', async () => {
  try { const name = await driver.connectSerial(); toast(`Puerto serie abierto: ${name}`); log(`Serie conectada: ${name} a ${driver.serialBaudRate} bps. Haz una prueba para validar la velocidad y el protocolo.`, 'ok'); }
  catch (error) { log(`Conexión serie fallida: ${error.message}`, 'error'); toast(error.message); }
});
$('#rawbtBtn').addEventListener('click', async () => {
  if (!/Android/i.test(navigator.userAgent)) { toast('RawBT requiere Android. Puedes usar BLE o USB compatible.'); return; }
  if (driver.connected) await driver.disconnect();
  driver.mode = 'rawbt';
  updatePrinter('rawbt', 'RawBT');
  toast('RawBT seleccionado. El resultado se confirma en la app RawBT al enviar.');
  log('RawBT seleccionado como puente manual; no se ha enviado ningún ticket.', 'info');
});
$('#disconnectBtn').addEventListener('click', async () => {
  await driver.disconnect();
  updateConnectorSummary();
  toast('Enlace de impresora desconectado.');
});
$('#saveBleProfileBtn').addEventListener('click', () => {
  try {
    driver.setBleProfile($('#bleServiceUuid').value, $('#bleCharacteristicUuid').value, $('#bleChunkSize').value);
    $('#bleProfileStatus').textContent = `Perfil guardado: ${driver.bleChunkSize} bytes por paquete. Vincula de nuevo para aplicarlo.`;
    toast('Perfil BLE guardado en este dispositivo.');
  } catch (error) { toast(error.message); }
});
$('#saveSerialProfileBtn').addEventListener('click', () => {
  try {
    driver.setSerialBaudRate($('#serialBaudRate').value);
    $('#serialProfileStatus').textContent = `Perfil guardado: ${driver.serialBaudRate} bps · 8N1.`;
    toast('Perfil serie guardado en este dispositivo.');
  } catch (error) { toast(error.message); }
});

let deferredInstallPrompt;
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferredInstallPrompt = event; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $('#installBtn').hidden = true;
});

try {
  const imported = await projectManager.importFromLocation();
  if (imported) { toast(`Proyecto importado: ${imported.name}`); log(`Proyecto importado desde enlace: ${imported.name}.`, 'ok'); switchTab('projects'); }
} catch (error) { toast(`No se pudo importar: ${error.message}`); }
setMappingEditor();
renderProjects();
syncTriggerFields();
$('#bleServiceUuid').value = driver.bleService;
$('#bleCharacteristicUuid').value = driver.bleCharacteristic;
$('#bleChunkSize').value = String(driver.bleChunkSize);
$('#serialBaudRate').value = String(driver.serialBaudRate);
updatePrinter('disconnected', '—');
const features = [`Web Bluetooth LE: ${navigator.bluetooth ? 'disponible' : 'no disponible'}`, `WebUSB: ${navigator.usb ? 'disponible' : 'no disponible'}`, `Web Serial: ${navigator.serial ? 'disponible' : 'no disponible'}`, `RawBT: ${/Android/i.test(navigator.userAgent) ? 'Android detectado' : 'requiere Android'}`];
$('#capabilityText').textContent = features.join(' · ');
log('PrintLink listo. La actividad del monitor se genera con conectores reales o JSON enviado manualmente.', 'ok');
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(registration => registration.update())
    .catch(error => log(`No se pudo activar el modo offline: ${error.message}`, 'error'));
}
