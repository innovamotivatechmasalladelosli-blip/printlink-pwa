import { ProjectManager } from './project-manager.js';
import { ConnectorEngine } from './connector-engine.js';
import { PrinterDriver } from './printer-driver.js';
import { DocumentDesigner } from './document-designer.js';
import { applyMapping, DEFAULT_SAMPLE_JSON, DEFAULT_SCRIPT, EXAMPLE_EVENT, listSamplePaths, normalizeMapping } from './data-mapper.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const toastNode = $('#toast');
let toastTimer;
let editingId = null;
let rawBtActive = false;
let designer = null;

function toast(message) {
  toastNode.textContent = message;
  toastNode.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastNode.classList.remove('show'), 3700);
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
  while ($('#console').children.length > 100) $('#console').lastElementChild.remove();
}

const projectManager = new ProjectManager(() => renderProjects());
const driver = new PrinterDriver({ onStatus: (state, name) => updatePrinter(state, name) });
const engine = new ConnectorEngine({
  onLog: (message, kind) => log(message, kind),
  onStatus: () => updateConnectorSummary()
});

function updatePrinter(state, name) {
  const connected = state === 'connected';
  const badge = $('#printerBadge');
  badge.textContent = connected ? 'CONECTADA' : state === 'rawbt' ? 'ENVIADO A RAWBT' : 'SIN CONECTAR';
  badge.className = `badge ${connected ? 'good' : state === 'rawbt' ? 'warn' : ''}`;
  $('#printerName').textContent = connected ? name : state === 'rawbt' ? 'RawBT' : '—';
  $('#printerSub').textContent = connected ? 'Lista para recibir tickets ESC/POS' : 'Bluetooth · USB · RawBT Android';
  $('#deviceStatus').textContent = connected ? `Conectada: ${name}` : state === 'rawbt' ? 'Trabajo enviado a RawBT' : 'Sin conexión';
  const dot = $('#deviceDot');
  dot.style.background = connected ? 'var(--green)' : state === 'rawbt' ? '#f5c879' : '#778198';
  dot.style.boxShadow = connected ? '0 0 10px rgba(109,224,178,.65)' : 'none';
  rawBtActive = state === 'rawbt';
  if (designer) void designer.refreshPrinters();
}

function updateConnectorSummary() {
  const count = engine.activeCount();
  $('#activeCount').textContent = String(count);
  $('#connectorBadge').textContent = count ? 'CONECTADO' : 'DETENIDOS';
  $('#connectorBadge').className = `badge ${count ? 'good' : ''}`;
  $$('.project-row').forEach(row => {
    const button = row.querySelector('[data-action="run"]');
    if (button) button.textContent = engine.isRunning(row.dataset.id) ? '■ Detener' : '▷ Conectar';
  });
}

function renderProjects() {
  const projects = projectManager.list();
  const list = $('#projectList');
  list.replaceChildren();
  $('#projectCount').textContent = String(projects.length);
  $('#projectsBadge').textContent = `${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'}`;
  if (!projects.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Todavía no hay proyectos. Crea uno para conectar una fuente de eventos.';
    list.append(empty);
    $('#ticketPreview').textContent = 'Agrega un proyecto para ver una vista previa.';
    return;
  }
  for (const project of projects) {
    const row = document.createElement('div');
    row.className = 'project-row';
    row.dataset.id = project.id;
    const info = document.createElement('div');
    info.className = 'project-info';
    const name = document.createElement('strong'); name.textContent = project.name;
    const detail = document.createElement('small'); detail.textContent = `${project.source.type.toUpperCase()} · ${project.source.url || 'manual'}`;
    info.append(name, detail);
    const actions = document.createElement('div'); actions.className = 'project-actions';
    actions.append(
      actionButton(engine.isRunning(project.id) ? '■ Detener' : '▷ Conectar', 'run', project.id, 'small'),
      actionButton('Editar', 'edit', project.id, 'small'),
      actionButton('Compartir', 'share', project.id, 'small'),
      actionButton('Eliminar', 'delete', project.id, 'small danger')
    );
    row.append(info, actions);
    list.append(row);
  }
  updateConnectorSummary();
  showPreview(projects[0]);
}

function actionButton(text, action, id, className = 'small') {
  const button = document.createElement('button');
  button.type = 'button'; button.className = `btn ${className}`; button.textContent = text;
  button.dataset.action = action; button.dataset.id = id;
  return button;
}

function showPreview(project) {
  $('#ticketPreview').textContent = textPreview(project.template);
}

function textPreview(template) {
  const sample = { titulo: 'Pedido nuevo', numero: '1048', fecha: new Date().toLocaleString('es-MX'), detalle: '2 × Café\n1 × Pan artesanal', qr: 'https://ejemplo.com/pedido' };
  return String(template).replace(/{{\s*([^{}]+)\s*}}/g, (_match, key) => {
    const value = key.trim().split('.').reduce((current, prop) => current?.[prop], sample);
    return value == null ? `{{${key}}}` : typeof value === 'object' ? JSON.stringify(value) : String(value);
  }).replace(/\[\/?(?:B|BIG|CENTER)\]/gi, '').replace(/\[QR:([\s\S]*?)\]/gi, '▦ Código QR: $1').trim();
}

designer = new DocumentDesigner({
  driver,
  onPrinterChange: updatePrinter,
  onTemplateChange: template => { $('#ticketPreview').textContent = textPreview(template); },
  onPrint: () => printDesignerSample(),
  onLog: log,
  onToast: toast
});

function resetForm() {
  editingId = null;
  $('#projectForm').reset();
  $('#pollInterval').value = '15';
  $('#editorTitle').textContent = 'Crear proyecto';
  syncTriggerFields();
  setMappingEditor({ mode: 'visual', fields: [], script: DEFAULT_SCRIPT });
  designer.setTemplate($('#ticketTemplate').value);
}

function syncTriggerFields() {
  const manual = $('#triggerType').value === 'manual';
  $('#urlField').classList.toggle('hidden', manual);
  $('#intervalField').classList.toggle('hidden', $('#triggerType').value !== 'rest');
  $('#sourceUrl').required = !manual;
}

function fillForm(project) {
  editingId = project.id;
  $('#editorTitle').textContent = 'Editar proyecto';
  $('#projectName').value = project.name;
  $('#triggerType').value = project.source.type;
  $('#sourceUrl').value = project.source.url;
  $('#pollInterval').value = String(Math.max(5, Math.round(project.source.intervalMs / 1000)));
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
  target.className = 'mapping-target'; target.value = field.target || ''; target.placeholder = 'ej. numero'; target.maxLength = 40; target.autocomplete = 'off';
  const path = document.createElement('input');
  path.className = 'mapping-path'; path.value = field.path || ''; path.placeholder = 'ej. order.id'; path.maxLength = 240; path.autocomplete = 'off'; path.setAttribute('list', 'mappingPathSuggestions');
  const transform = document.createElement('select');
  transform.className = 'mapping-transform';
  for (const [value, label] of [['text', 'Texto'], ['trim', 'Quitar espacios'], ['uppercase', 'Mayúsculas'], ['lowercase', 'Minúsculas'], ['number', 'Número'], ['date', 'Fecha local'], ['json', 'JSON']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = label; transform.append(option);
  }
  transform.value = field.transform || 'text';
  const fallback = document.createElement('input');
  fallback.className = 'mapping-fallback'; fallback.value = field.fallback || ''; fallback.placeholder = 'opcional'; fallback.maxLength = 1_000;
  const remove = document.createElement('button');
  remove.type = 'button'; remove.className = 'btn small mapping-remove'; remove.textContent = 'Quitar'; remove.setAttribute('aria-label', 'Quitar este campo del mapeo');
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
    const empty = document.createElement('div'); empty.className = 'mapping-empty';
    empty.textContent = 'Aún no hay campos. Añade uno para relacionar el JSON del conector con tu ticket.';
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
      const option = document.createElement('option'); option.value = path; suggestions.append(option);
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
  $('#mappingPreview').textContent = 'La salida transformada aparecerá aquí.';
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

async function handleEvent(event, project) {
  let mappedEvent;
  try { mappedEvent = await applyMapping(event, project.mapping); }
  catch (error) { log(`Error de mapeo en ${project.name}: ${error.message}`, 'error'); return; }
  const data = dataForEvent(mappedEvent);
  if (!driver.connected) { log(`Evento de ${project.name} recibido; conecta una impresora para imprimir.`, 'info'); return; }
  try { await driver.print(project.template, data); log(`Ticket enviado a ${driver.name}: ${project.name}.`, 'ok'); }
  catch (error) { log(`Error de impresión: ${error.message}`, 'error'); }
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
$('#projectForm').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const project = projectManager.upsert({
      id: editingId || undefined,
      name: $('#projectName').value,
      source: { type: $('#triggerType').value, url: $('#sourceUrl').value, intervalMs: Number($('#pollInterval').value) * 1000 },
      mapping: readMappingForm(),
      template: $('#ticketTemplate').value
    });
    log(`Proyecto guardado: ${project.name}.`, 'ok');
    showPreview(project);
    resetForm();
    toast('Proyecto guardado en este dispositivo.');
  } catch (error) { toast(error.message); }
});
$('#cancelEditBtn').addEventListener('click', resetForm);
$('#newProjectBtn').addEventListener('click', () => { resetForm(); $('#projectName').focus(); $('#editorCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
$('#projectList').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  const project = projectManager.get(id);
  if (!project) return;
  if (action === 'edit') fillForm(project);
  if (action === 'delete') {
    engine.stop(id); projectManager.remove(id); log(`Proyecto eliminado: ${project.name}.`, 'info');
  }
  if (action === 'run') {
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
      await navigator.clipboard.writeText(link);
      toast('Enlace de importación copiado al portapapeles.');
      log(`Enlace de importación creado para ${project.name}.`, 'ok');
    } catch (error) {
      if (error.name === 'NotAllowedError') toast('El navegador no permitió copiar. Revisa el permiso del portapapeles.');
      else toast(error.message);
    }
  }
});

async function printSample() {
  const sample = { titulo: 'PrintLink · Prueba', numero: '0001', fecha: new Date().toLocaleString('es-MX'), detalle: 'Conexión ESC/POS lista', qr: 'https://example.com' };
  try {
    if (rawBtActive) { await driver.printViaRawBT('[CENTER][BIG]PrintLink[/BIG][/CENTER]\nPrueba de impresión\n[QR:{{qr}}]\n\n\n', sample); return; }
    await driver.print('[CENTER][BIG]PrintLink[/BIG][/CENTER]\nPrueba de impresión\n{{fecha}}\n[QR:{{qr}}]\n\n\n', sample);
    log('Ticket de prueba enviado.', 'ok');
  } catch (error) { toast(error.message); }
}

async function printDesignerSample() {
  const sample = { titulo: 'Pedido de ejemplo', numero: '1048', fecha: new Date().toLocaleString('es-MX'), detalle: '2 × Café\n1 × Pan artesanal', qr: 'https://ejemplo.com/pedido' };
  try {
    if (rawBtActive) await driver.printViaRawBT($('#ticketTemplate').value, sample);
    else await driver.print($('#ticketTemplate').value, sample);
    log(`Prueba del diseñador enviada a ${driver.name}.`, 'ok');
    toast('Prueba enviada a la impresora seleccionada.');
  } catch (error) { toast(error.message); }
}
$('#quickPrintBtn').addEventListener('click', printSample);
$('#printDeviceTestBtn').addEventListener('click', printSample);
$('#simulateBtn').addEventListener('click', () => {
  const project = projectManager.list()[0];
  if (project) {
    const hasMapping = project.mapping?.mode === 'script' || project.mapping?.fields?.length;
    const sample = hasMapping ? EXAMPLE_EVENT : { titulo: 'Pedido de demostración', numero: String(Math.floor(Math.random() * 8000 + 1000)), fecha: new Date().toLocaleString('es-MX'), detalle: '1 × Producto de ejemplo', qr: 'https://ejemplo.com/pedido' };
    void handleEvent(sample, project);
  }
  else log('Evento de demostración recibido. Crea un proyecto para probar su plantilla.', 'info');
});
$('#clearLogBtn').addEventListener('click', () => $('#console').replaceChildren());
$('#bluetoothBtn').addEventListener('click', async () => {
  try { const name = await driver.connectBluetooth(); toast(`Impresora conectada: ${name}`); log(`Bluetooth conectado: ${name}.`, 'ok'); }
  catch (error) { toast(error.message); }
});
$('#usbBtn').addEventListener('click', async () => {
  try { const name = await driver.connectUsb(); toast(`Impresora conectada: ${name}`); log(`USB conectado: ${name}.`, 'ok'); }
  catch (error) { toast(error.message); }
});
$('#rawbtBtn').addEventListener('click', async () => {
  if (!/Android/i.test(navigator.userAgent)) { toast('RawBT requiere Android. Puedes usar Web Bluetooth o USB en un navegador compatible.'); return; }
  if (driver.connected) await driver.disconnect();
  driver.mode = 'rawbt';
  updatePrinter('rawbt', 'RawBT');
  toast('RawBT seleccionado. Pulsa “Imprimir prueba” para enviar el trabajo.');
  log('Puente RawBT listo para enviar ESC/POS desde Android.', 'info');
});
$('#disconnectBtn').addEventListener('click', async () => { engine.stopAll(); await driver.disconnect(); updateConnectorSummary(); toast('Conexiones detenidas.'); });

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
const features = [`Web Bluetooth: ${navigator.bluetooth ? 'disponible' : 'no disponible'}`, `WebUSB: ${navigator.usb ? 'disponible' : 'no disponible'}`, `RawBT: ${/Android/i.test(navigator.userAgent) ? 'Android detectado' : 'requiere Android'}`];
$('#capabilityText').textContent = features.join(' · ');
log('PrintLink inició en este dispositivo. Los proyectos se guardan localmente.', 'ok');
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(error => log(`No se pudo activar el modo offline: ${error.message}`, 'error'));
