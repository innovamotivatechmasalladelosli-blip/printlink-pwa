import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const profile = await mkdtemp(join(tmpdir(), 'printlink-chromium-'));
const processes = [];

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => server.listen(0, '127.0.0.1', error => error ? reject(error) : resolveListen()));
  const { port } = server.address();
  await new Promise(resolveClose => server.close(resolveClose));
  return port;
}

async function waitFor(label, operation, timeoutMs = 12_000) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeoutMs) {
    try {
      const result = await operation();
      if (result) return result;
    } catch (error) { lastError = error; }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 80));
  }
  throw new Error(`Tiempo agotado esperando ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

class DevToolsPage {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.exceptions = [];
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') this.exceptions.push(message.params.exceptionDetails.text);
      if (message.id && this.pending.has(message.id)) {
        const { resolve: resolveCall, reject: rejectCall } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) rejectCall(new Error(message.error.message));
        else resolveCall(message.result);
      }
    });
  }

  call(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolveCall, rejectCall) => {
      this.pending.set(id, { resolve: resolveCall, reject: rejectCall });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, userGesture = true) {
    const response = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture
    });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
    return response.result?.value;
  }

  async navigate(url) {
    await this.call('Page.navigate', { url });
    await waitFor(`carga de ${url}`, async () => await this.evaluate('document.readyState') === 'complete');
  }

  async waitForSelector(selector, timeoutMs = 12_000) {
    return waitFor(`selector ${selector}`, async () => await this.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), timeoutMs);
  }
}

try {
  const [httpPort, sitePort, debugPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const server = spawn('python3', ['-m', 'http.server', String(httpPort), '--bind', '127.0.0.1', '--directory', repo], { stdio: 'ignore' });
  const siteServer = spawn('python3', ['-m', 'http.server', String(sitePort), '--bind', '127.0.0.1', '--directory', repo], { stdio: 'ignore' });
  processes.push(server, siteServer);
  await Promise.all([
    waitFor('servidor PrintLink', async () => (await fetch(`http://127.0.0.1:${httpPort}/`)).ok),
    waitFor('servidor del sitio externo', async () => (await fetch(`http://127.0.0.1:${sitePort}/tests/fixtures/ai-site.html`)).ok)
  ]);

  const chromium = spawn(process.env.CHROMIUM_PATH || 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-allow-origins=*', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank'
  ], { stdio: 'ignore', detached: process.platform !== 'win32' });
  processes.push(chromium);

  const targets = await waitFor('Chrome DevTools', async () => {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json`);
    if (!response.ok) return null;
    const list = await response.json();
    return list.find(target => target.type === 'page' && target.webSocketDebuggerUrl);
  });
  const socket = new WebSocket(targets.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });
  const page = new DevToolsPage(socket);
  await page.call('Page.enable');
  await page.call('Runtime.enable');
  await page.navigate(`http://127.0.0.1:${httpPort}/`);
  await page.evaluate('localStorage.clear(); location.reload()');
  await page.waitForSelector('.empty strong');
  assert.equal(await page.evaluate("document.querySelector('.section.active').id"), 'tab-projects', 'abre directamente en Tus proyectos');
  assert.equal(await page.evaluate("document.querySelector('#projectsPageHead h2').textContent"), 'Tus proyectos');
  assert.equal(await page.evaluate("document.querySelector('#newProjectBtn').textContent.includes('Crear proyecto')"), true, 'el CTA de crear queda en la cabecera');
  assert.equal(await page.evaluate("document.querySelectorAll('#tab-printer .device-card').length"), 4, 'muestra BLE, USB, Serie y RawBT como transportes disponibles');
  assert.equal(await page.evaluate("document.querySelector('.empty strong').textContent"), 'Todavía no tienes proyectos');
  assert.equal(await page.evaluate("document.querySelectorAll('#homeIntegrations [data-connect-assistant]').length"), 3, 'muestra Antigravity, Codex y Claude debajo de los proyectos');
  await page.evaluate("document.querySelector('[data-connect-assistant=claude]').click()");
  assert.equal(await page.evaluate("document.querySelector('.section.active').id"), 'tab-integrations', 'Conectar desde inicio abre el flujo real de Integraciones');
  assert.equal(await page.evaluate("document.querySelector('#claudeProvider').open"), true, 'la tarjeta de Claude selecciona su bloque de configuración');
  assert.equal(await page.evaluate("document.querySelector('#generateAssistantCodeBtn').disabled"), true, 'el código requiere elegir un proyecto existente');
  await page.evaluate("document.querySelector('[data-tab=projects]').click()");
  assert.equal(await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"), '#c7ee70', 'la interfaz aplica el tema oscuro mate con acento mineral');

  await page.evaluate("document.querySelector('#newProjectBtn').click()");
  await page.waitForSelector('#editorCard:not([hidden])');
  assert.equal(await page.evaluate("document.querySelector('.app').classList.contains('project-editor-open')"), true, 'crear proyecto activa el modo enfocado');
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.sidebar')).display"), 'none', 'la navegación global se oculta durante la edición');
  assert.equal(await page.evaluate("document.querySelector('.section.active').id"), 'tab-projects', 'Monitor e Impresora no sustituyen el editor');
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#designerPrinterSelect')).display !== 'none'"), true, 'la impresora de destino sigue disponible dentro de Diseño del ticket');
  await page.evaluate("document.querySelector('#projectsBackBtn').click()");
  assert.equal(await page.evaluate("document.querySelector('.app').classList.contains('project-editor-open')"), false, 'volver restaura el modo normal');
  assert.notEqual(await page.evaluate("getComputedStyle(document.querySelector('.sidebar')).display"), 'none', 'la navegación vuelve al cancelar');
  await page.evaluate("document.querySelector('#newProjectBtn').click()");
  await page.waitForSelector('#editorCard:not([hidden])');
  await page.evaluate(`(() => {
    document.querySelector('#projectName').value = 'Prueba navegador';
    const type = document.querySelector('#triggerType');
    type.value = 'sse';
    type.dispatchEvent(new Event('change', { bubbles: true }));
    const sseEvent = document.querySelector('#sseEventField');
    const sseControlShown = !sseEvent.classList.contains('hidden');
    const rest = document.querySelector('#triggerType');
    rest.value = 'rest';
    rest.dispatchEvent(new Event('change', { bubbles: true }));
    const restControlsShown = !document.querySelector('#intervalField').classList.contains('hidden') && document.querySelector('#sourceUrl').required;
    document.querySelector('#sseEventName').value = 'order.created';
    type.value = 'manual';
    type.dispatchEvent(new Event('change', { bubbles: true }));
    window.__sseControlWorks = sseControlShown && sseEvent.classList.contains('hidden') && restControlsShown && !document.querySelector('#sourceUrl').required;
    const numberPath = document.querySelectorAll('.mapping-path')[1];
    numberPath.value = 'order.id';
    const template = document.querySelector('#ticketTemplate');
    template.value = 'Pedido {{numero}}';
    template.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#projectForm').requestSubmit();
  })()`);
  assert.equal(await page.evaluate('window.__sseControlWorks'), true, 'el ajuste SSE solo aparece al elegir ese tipo de fuente');
  await waitFor('proyecto creado', async () => await page.evaluate("document.querySelector('.project-info strong')?.textContent === 'Prueba navegador'"));
  assert.equal(await page.evaluate("document.querySelector('.app').classList.contains('project-editor-open')"), false, 'guardar restaura el modo normal');
  await page.evaluate(`(() => {
    window.__assistantDownloads = [];
    window.__originalAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { window.__assistantDownloads.push(this.download); };
    document.querySelector('[data-connect-assistant=codex]').click();
  })()`);
  assert.equal(await page.evaluate("document.querySelector('#integrationProjectSelect').options.length"), 2, 'el selector muestra el proyecto local disponible');
  assert.equal(await page.evaluate("document.querySelector('#codexProvider').open"), true, 'Codex queda seleccionado desde su tarjeta de inicio');
  assert.equal(await page.evaluate("document.querySelector('#assistantSetupTitle').textContent"), 'Configura Codex');
  await page.evaluate("document.querySelector('#generateAssistantCodeBtn').click()");
  await page.waitForSelector('#assistantCodeField:not([hidden])');
  const accessCode = await page.evaluate("document.querySelector('#assistantAccessCode').value");
  assert.match(accessCode, /^plp_[a-f0-9]{64}$/, 'genera un código aleatorio temporal para el proyecto');
  assert.match(await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1'))[0].integration.assistantGrants[0].tokenHash"), /^[a-f0-9]{64}$/, 'almacena el hash del código, no el texto del código');
  assert.match(await page.evaluate("window.__assistantDownloads[0]"), /^printlink-prueba-navegador-.*\.json$/, 'descarga el bundle local que consume MCP');
  await page.evaluate("HTMLAnchorElement.prototype.click = window.__originalAnchorClick; delete window.__originalAnchorClick; document.querySelector('[data-tab=projects]').click()");
  await page.evaluate("document.querySelector('.project-more summary').click(); document.querySelector('[data-action=integration]').click()");
  await page.waitForSelector('#integrationDialog[open]');
  assert.match(await page.evaluate("document.querySelector('#integrationCode').value"), /printlink-sdk\.js/);
  assert.match(await page.evaluate("document.querySelector('#integrationCode').value"), /button\.disabled = true/, 'el código base evita dobles clics durante el envío');
  assert.match(await page.evaluate("document.querySelector('#integrationPrompt').value"), /ChatGPT\/Codex/);
  assert.match(await page.evaluate("document.querySelector('#integrationPrompt').value"), /OpenAI/);
  assert.match(await page.evaluate("document.querySelector('#integrationPrompt').value"), /PrintLink\.open/, 'las instrucciones soportan eventos del sitio con apertura previa del popup');
  await page.evaluate(`(() => {
    document.querySelector('#integrationOrigins').value = ${JSON.stringify(`http://127.0.0.1:${sitePort}`)};
    document.querySelector('#integrationSaveBtn').click();
  })()`);
  const original = await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1'))[0]");
  assert.deepEqual(original.integration.allowedOrigins, [`http://127.0.0.1:${sitePort}`], 'guarda el origen local exacto del sitio externo');
  await page.evaluate("document.querySelector('#integrationCloseBtn').click()");
  assert.equal(original.source.type, 'manual');
  assert.match(original.template, /Pedido/);

  await page.evaluate("document.querySelector('[data-action=edit]').click()");
  await page.waitForSelector('#editorCard:not([hidden])');
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.sidebar')).display"), 'none', 'editar también oculta la navegación global');
  await page.evaluate(`(() => {
    document.querySelector('#projectName').value = 'Prueba navegador editada';
    document.querySelector('#projectForm').requestSubmit();
  })()`);
  await waitFor('proyecto editado', async () => await page.evaluate("document.querySelector('.project-info strong')?.textContent === 'Prueba navegador editada'"));
  assert.notEqual(await page.evaluate("getComputedStyle(document.querySelector('.sidebar')).display"), 'none', 'guardar la edición vuelve a mostrar la navegación');
  const edited = await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1'))[0]");
  assert.equal(edited.createdAt, original.createdAt, 'editar mantiene la fecha de creación');
  assert.ok(Date.parse(edited.updatedAt) >= Date.parse(original.updatedAt), 'editar actualiza la fecha de modificación');
  assert.deepEqual(edited.integration.allowedOrigins, original.integration.allowedOrigins, 'editar conserva la autorización web');

  await page.evaluate("document.querySelector('.project-more summary').click()");
  assert.equal(await page.evaluate("document.querySelector('.project-more').open"), true, 'las acciones secundarias se agrupan en Más');
  await page.evaluate("document.querySelector('[data-action=duplicate]').click()");
  await waitFor('copia de proyecto', async () => await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1')).length === 2"));
  const duplicate = await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1')).find(project => project.name === 'Prueba navegador editada (copia)')");
  assert.equal(duplicate.name, 'Prueba navegador editada (copia)');
  assert.deepEqual(duplicate.source, edited.source, 'la copia conserva la fuente');
  assert.deepEqual(duplicate.mapping, edited.mapping, 'la copia conserva el mapeo');
  assert.equal(duplicate.template, edited.template, 'la copia conserva la plantilla');
  assert.deepEqual(duplicate.integration.allowedOrigins, [], 'la copia no hereda orígenes autorizados');
  assert.notEqual(duplicate.id, edited.id, 'la copia recibe un identificador distinto');
  assert.equal(await page.evaluate("document.querySelector('#activeCount').textContent"), '0', 'duplicar no inicia conectores');
  await page.evaluate("window.confirm = () => true; [...document.querySelectorAll('.project-row')].find(row => row.textContent.includes('(copia)')).querySelector('[data-action=delete]').click()");
  await waitFor('limpieza de copia', async () => await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1')).length === 1"));

  await page.evaluate(`Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: async ({ url }) => { window.__sharedUrl = url; }
  });
  document.querySelector('.project-more summary').click();
  document.querySelector('[data-action=share]').click()`);
  const shareUrl = await waitFor('enlace compartido', async () => await page.evaluate('window.__sharedUrl'));
  assert.ok(shareUrl.includes('?import='), 'genera un enlace de importación');
  await page.navigate(shareUrl);
  await waitFor('importación guardada', async () => await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1')).length === 2"));
  assert.equal(await page.evaluate('location.search'), '', 'el enlace de importación se limpia tras guardarlo');
  const sharedCopy = await page.evaluate(`JSON.parse(localStorage.getItem('printlink.projects.v1')).find(project => project.id !== ${JSON.stringify(edited.id)})`);
  assert.deepEqual(sharedCopy.integration.allowedOrigins, [], 'el enlace compartido no transmite la allowlist local');
  await page.evaluate("window.confirm = () => true; document.querySelector('.project-more summary').click(); document.querySelector('.project-row [data-action=delete]').click()");
  await waitFor('eliminación de la copia', async () => await page.evaluate("JSON.parse(localStorage.getItem('printlink.projects.v1')).length === 1"));
  assert.equal(await page.evaluate("document.querySelector('.project-info strong').textContent"), 'Prueba navegador editada', 'eliminar la copia conserva el proyecto original editado');

  await page.evaluate(`(() => {
    document.querySelector('[data-tab=monitor]').click();
    const project = document.querySelector('#monitorProjectSelect');
    project.value = project.options[1].value;
    project.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#manualEventJson').value = '{"order":{"id":"INV-82"}}';
    document.querySelector('#manualEventBtn').click();
  })()`);
  await waitFor('evento procesado', async () => await page.evaluate("document.querySelector('#eventsCount').textContent === '1' && document.querySelector('#ticketPreview').textContent.includes('INV-82')"));
  assert.match(await page.evaluate("document.querySelector('#console').textContent"), /vincula una impresora a este proyecto o conecta una en el panel Impresora/);
  assert.equal(await page.evaluate("document.querySelector('#printedCount').textContent"), '0', 'sin hardware no afirma envíos ni impresión física');
  await page.navigate(`http://127.0.0.1:${sitePort}/tests/fixtures/ai-site.html`);
  await page.evaluate(`new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = ${JSON.stringify(`http://127.0.0.1:${httpPort}/printlink-sdk.js`)}; script.onload = resolve; script.onerror = reject; document.head.append(script); })`);
  assert.equal(await page.evaluate('location.origin'), `http://127.0.0.1:${sitePort}`, 'el botón vive en un origen distinto a PrintLink');
  const opened = await page.evaluate(`new Promise((resolve, reject) => {
    const button = document.querySelector('#connect-printlink');
    button.addEventListener('click', () => {
      try { resolve(window.PrintLink.open({ appUrl: ${JSON.stringify(`http://127.0.0.1:${httpPort}/`)} })); }
      catch (error) { reject(error); }
    }, { once: true });
    button.click();
  })`);
  assert.deepEqual(opened, { opened: true }, 'el clic de usuario abre PrintLink antes de que lleguen eventos automáticos');
  const bridgeResult = await page.evaluate(`new Promise((resolve, reject) => {
    window.addEventListener('order:created', event => window.PrintLink.send({ appUrl: ${JSON.stringify(`http://127.0.0.1:${httpPort}/`)}, projectId: ${JSON.stringify(original.id)}, event: { order: event.detail.order }, focus: false }).then(resolve, reject), { once: true });
    setTimeout(() => window.dispatchEvent(new CustomEvent('order:created', { detail: { order: { id: 'WEB-104' } } })), 500);
  })`, false);
  assert.equal(bridgeResult.processed, true, 'PrintLink procesó el evento enviado por el SDK');
  assert.equal(bridgeResult.sent, false, 'sin hardware el acuse no afirma envío físico');
  assert.match(bridgeResult.message, /vincula una impresora|conecta una/);
  await page.evaluate("window.open('', 'printlink-web-bridge')?.close()");
  await page.navigate(`http://127.0.0.1:${httpPort}/`);
  await page.waitForSelector('.project-row');

  await page.evaluate(`(() => {
    document.querySelector('[data-tab=projects]').click();
    document.querySelector('.project-row [data-action=edit]').click();
  })()`);
  await page.waitForSelector('#editorCard:not([hidden])');
  await page.evaluate(`(() => {
    const mode = document.querySelector('#mappingMode');
    mode.value = 'script';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#mappingSample').value = '{"order":{"items":[{"id":"T-1","name":"Café","quantity":2,"line_total":21.5},{"id":"T-2","name":"Pan","quantity":1,"line_total":8.25}]}}';
    document.querySelector('#mappingScript').value = "const items = helpers.get(event, 'order.items', []); return { numero: helpers.get(event, 'order.items[0].id', 'missing'), lineas: helpers.join(items, ', ', 'name'), unidades: helpers.sum(items, 'quantity'), total: helpers.sum(items, 'line_total'), moneda: helpers.currency(helpers.sum(items, 'line_total'), 'MXN', 'en-US'), redondeado: helpers.round(2.345, 2) };";
    document.querySelector('#testMappingBtn').click();
  })()`);
  await waitFor('mapeo JavaScript con ruta de arreglo', async () => await page.evaluate(`(() => {
    try { return JSON.parse(document.querySelector('#mappingPreview').textContent).numero === 'T-1'; }
    catch { return false; }
  })()`));
  await waitFor('fin del diagnóstico JavaScript', async () => await page.evaluate("!document.querySelector('#testMappingBtn').disabled"));
  const scriptedOutput = JSON.parse(await page.evaluate("document.querySelector('#mappingPreview').textContent"));
  assert.equal(scriptedOutput.numero, 'T-1');
  assert.equal(scriptedOutput.lineas, 'Café, Pan');
  assert.equal(scriptedOutput.unidades, 3);
  assert.equal(scriptedOutput.total, 29.75);
  assert.match(scriptedOutput.moneda, /29\.75/);
  assert.equal(scriptedOutput.redondeado, 2.35);

  await page.evaluate(`(() => {
    const mode = document.querySelector('#mappingMode');
    mode.value = 'visual';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('.mapping-target').value = 'visualCheck';
    document.querySelector('.mapping-path').value = 'order.id';
    document.querySelector('#mappingSample').value = '{"order":{"id":"V-17"}}';
    document.querySelector('#testMappingBtn').click();
  })()`);
  await waitFor('fin del diagnóstico visual', async () => await page.evaluate("!document.querySelector('#testMappingBtn').disabled"));
  const visualOutput = await page.evaluate("document.querySelector('#mappingPreview').textContent");
  assert.equal(JSON.parse(visualOutput).visualCheck, 'V-17', `salida del mapeo visual: ${visualOutput}`);

  await page.evaluate(`(() => {
    const template = document.querySelector('#ticketTemplate');
    template.value = '[CENTER][B]PrintLink[/B][/CENTER]\\nPedido {{numero}}';
    template.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#designerVariableSelect').value = 'qr';
    document.querySelector('#designerCanvas').focus();
    document.querySelector('#designerVariableBtn').click();
    document.querySelector('#designerQrValue').value = 'https://ejemplo.test/ticket';
    document.querySelector('#designerQrBtn').click();
    document.querySelector('#designerDividerBtn').click();
    const width = document.querySelector('#designerPaperWidth');
    width.value = '80';
    width.dispatchEvent(new Event('change', { bubbles: true }));
    window.__designerTemplate = template.value;
  })()`);
  assert.equal(await page.evaluate("document.querySelector('#designerCanvas').dataset.paperWidth"), '80', 'el ancho elegido se refleja en el lienzo del diseñador');
  assert.equal(await page.evaluate("localStorage.getItem('printlink.paperWidth')"), '80', 'el ancho de papel persiste localmente');
  assert.match(await page.evaluate('window.__designerTemplate'), /\{\{qr\}\}/, 'el editor inserta variables de plantilla');
  assert.match(await page.evaluate('window.__designerTemplate'), /\[QR:https:\/\/ejemplo\.test\/ticket\]/, 'el editor inserta un bloque de código QR');
  assert.match(await page.evaluate('window.__designerTemplate'), /─{5,}/, 'el editor inserta un separador');
  await page.evaluate(`(() => {
    const template = document.querySelector('#ticketTemplate');
    template.value += '\\n[ALIGN:right]Total\\n[FEED:2][CUT:PARTIAL][DRAWER]';
    template.dispatchEvent(new Event('input', { bubbles: true }));
    window.__commandPreview = document.querySelector('#designerCanvas').innerText;
    document.querySelector('#designerCanvas').dispatchEvent(new Event('input', { bubbles: true }));
    window.__advancedTemplate = template.value;
  })()`);
  assert.match(await page.evaluate('window.__commandPreview'), /Avance · 2 líneas/);
  assert.match(await page.evaluate('window.__commandPreview'), /Corte parcial/);
  assert.match(await page.evaluate('window.__commandPreview'), /Pulso de cajón/);
  assert.match(await page.evaluate('window.__advancedTemplate'), /\[ALIGN:right\]/i, 'conserva alineación derecha al editar');
  assert.match(await page.evaluate('window.__advancedTemplate'), /\[CUT:PARTIAL\]/, 'conserva los comandos ESC/POS al editar');
  await page.evaluate("document.querySelector('#designerPrintBtn').click()");
  await waitFor('rechazo visible de impresión sin destino', async () => await page.evaluate("document.querySelector('#console').textContent.includes('No hay') || document.querySelector('#toast').textContent.includes('impresora')"));
  assert.equal(await page.evaluate("document.querySelector('#printedCount').textContent"), '0', 'sin dispositivo no cuenta envío ni afirma impresión');

  await page.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, 'la interfaz no desborda horizontalmente en viewport móvil');
  assert.equal(await page.evaluate("document.querySelector('#printerStatusTop').textContent.includes('desconectada')"), true);
  assert.deepEqual(page.exceptions, [], `sin excepciones de navegador: ${page.exceptions.join('; ')}`);
  socket.close();
  console.log('OK: Chromium probó proyectos y allowlists locales, privacidad al compartir, diálogo para IA, SDK cross-origin, apertura por clic y evento web/acuse dinámico, entradas manuales, mapeo, diseñador, rechazo sin impresora y viewport móvil; sin impresión física afirmada.');
} finally {
  for (const child of processes) {
    if (child.exitCode !== null) continue;
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM');
      else child.kill('SIGTERM');
    } catch { child.kill('SIGTERM'); }
  }
  await Promise.all(processes.map(child => new Promise(resolveExit => {
    if (child.exitCode !== null || child.signalCode !== null) return resolveExit();
    child.once('exit', resolveExit);
    setTimeout(resolveExit, 5_000).unref();
  })));
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(profile, { recursive: true, force: true });
      break;
    } catch (error) {
      if (error.code !== 'ENOTEMPTY' || attempt === 9) throw error;
      await new Promise(resolveDelay => setTimeout(resolveDelay, 200));
    }
  }
}
