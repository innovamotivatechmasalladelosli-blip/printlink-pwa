const SAMPLE_DATA = {
  titulo: 'Pedido de ejemplo',
  numero: '1048',
  fecha: new Date().toLocaleString('es-MX'),
  detalle: '2 × Café\n1 × Pan artesanal',
  qr: 'https://ejemplo.com/pedido'
};

const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function readPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writePreference(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function resolveSample(path) {
  return path.trim().split('.').reduce((value, key) => value == null ? '' : value[key], SAMPLE_DATA) ?? `{{${path}}}`;
}

function previewTokens(value) {
  return String(value).replace(/{{\s*([^{}]+)\s*}}/g, (_match, key) => String(resolveSample(key)));
}

function renderInline(text, state) {
  const value = String(text);
  if (!value) return '';
  const classes = ['designer-text'];
  if (state.bold) classes.push('designer-bold');
  if (state.big) classes.push('designer-big');
  return `<span class="${classes.join(' ')}">${escapeHtml(value)}</span>`;
}

export function renderDesignerHtml(template) {
  const lines = [{ segments: [], align: 'left' }];
  const state = { bold: false, big: false, align: 'left' };
  const appendText = value => {
    const parts = value.split('\n');
    parts.forEach((part, index) => {
      if (part) lines.at(-1).segments.push(renderInline(part, state));
      if (index < parts.length - 1) lines.push({ segments: [], align: state.align });
    });
  };
  const tokens = String(template ?? '').split(/(\[\/?(?:B|BIG|CENTER)\]|\[ALIGN:(?:LEFT|CENTER|RIGHT)\]|\[FEED:\d{1,2}\]|\[CUT(?::PARTIAL)?\]|\[DRAWER\]|\[QR:[\s\S]*?\]|\{\{\s*[^{}]+\s*\}\})/gi);

  for (const token of tokens) {
    if (!token) continue;
    const upper = token.toUpperCase();
    if (upper === '[B]') { state.bold = true; continue; }
    if (upper === '[/B]') { state.bold = false; continue; }
    if (upper === '[BIG]') { state.big = true; continue; }
    if (upper === '[/BIG]') { state.big = false; continue; }
    if (upper === '[CENTER]') { state.align = 'center'; lines.at(-1).align = 'center'; continue; }
    if (upper === '[/CENTER]') { state.align = 'left'; continue; }
    const alignment = token.match(/^\[ALIGN:(LEFT|CENTER|RIGHT)\]$/i);
    if (alignment) { state.align = alignment[1].toLowerCase(); lines.at(-1).align = state.align; continue; }

    const qr = token.match(/^\[QR:([\s\S]*?)\]$/i);
    if (qr) {
      const content = qr[1];
      lines.at(-1).segments.push(`<span class="designer-atom designer-qr" data-designer-token="qr" data-qr-template="${escapeHtml(content)}" contenteditable="false" title="Código QR: ${escapeHtml(content)}">▦ QR · ${escapeHtml(previewTokens(content))}</span>`);
      continue;
    }

    const command = token.match(/^\[(FEED:(\d{1,2})|CUT(?::PARTIAL)?|DRAWER)\]$/i);
    if (command) {
      const commandName = command[1].toUpperCase();
      const label = commandName.startsWith('FEED:') ? `Avance · ${command[2]} líneas`
        : commandName === 'CUT:PARTIAL' ? 'Corte parcial'
          : commandName === 'CUT' ? 'Corte' : 'Pulso de cajón';
      lines.at(-1).segments.push(`<span class="designer-atom designer-command" data-designer-token="command" data-command-token="${escapeHtml(token)}" contenteditable="false" title="Comando ESC/POS: ${escapeHtml(token)}">${escapeHtml(label)}</span>`);
      continue;
    }

    const variable = token.match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
    if (variable) {
      const key = variable[1].trim();
      const templateToken = `{{${key}}}`;
      const sample = resolveSample(key);
      const classes = ['designer-atom', 'designer-variable'];
      if (state.bold) classes.push('designer-bold');
      if (state.big) classes.push('designer-big');
      lines.at(-1).segments.push(`<span class="${classes.join(' ')}" data-designer-token="variable" data-template-token="${escapeHtml(templateToken)}" contenteditable="false" title="Campo dinámico: ${escapeHtml(templateToken)}">${escapeHtml(sample)}</span>`);
      continue;
    }

    appendText(token);
  }

  return lines.map(line => `<div class="designer-line" data-designer-line data-align="${line.align}" style="text-align:${line.align}">${line.segments.join('') || '<br>'}</div>`).join('');
}

function isBlock(element) {
  return ['DIV', 'P', 'LI'].includes(element.tagName);
}

function serializeNode(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue.replace(/\u200b/g, '');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const atomToken = node.matches('[data-designer-token="variable"]')
    ? node.dataset.templateToken || ''
    : node.matches('[data-designer-token="qr"]') ? `[QR:${node.dataset.qrTemplate || ''}]`
      : node.matches('[data-designer-token="command"]') ? node.dataset.commandToken || '' : null;
  if (atomToken !== null) {
    const bold = node.classList.contains('designer-bold');
    const big = node.classList.contains('designer-big');
    return `${bold ? '[B]' : ''}${big ? '[BIG]' : ''}${atomToken}${big ? '[/BIG]' : ''}${bold ? '[/B]' : ''}`;
  }
  if (node.tagName === 'BR') return '\n';

  const content = [...node.childNodes].map(serializeNode).join('');
  const bold = node.tagName === 'B' || node.tagName === 'STRONG' || node.classList.contains('designer-bold');
  const big = node.classList.contains('designer-big') || (node.tagName === 'FONT' && Number(node.getAttribute('size')) >= 5);
  const centered = node.dataset.align === 'center' || node.style.textAlign === 'center' || node.getAttribute?.('align') === 'center';
  let output = content;
  if (bold) output = `[B]${output}[/B]`;
  if (big) output = `[BIG]${output}[/BIG]`;
  if (centered) output = `[CENTER]${output}[/CENTER]`;
  return output;
}

export function serializeDesignerCanvas(root) {
  const children = [...root.childNodes];
  if (!children.length) return '';
  let currentAlign = 'left';
  const blocks = children.map(child => {
    const align = ['left', 'center', 'right'].includes(child.dataset?.align) ? child.dataset.align : 'left';
    const body = serializeNode(child);
    const prefix = align === 'center' || align === currentAlign ? '' : `[ALIGN:${align}]`;
    currentAlign = align === 'center' ? 'left' : align;
    return `${prefix}${body}`;
  });
  return blocks.join('\n').replace(/^\n+|\n+$/g, '');
}

function makeVariableNode(key) {
  const token = `{{${key.trim()}}}`;
  const node = document.createElement('span');
  node.className = 'designer-atom designer-variable';
  node.dataset.designerToken = 'variable';
  node.dataset.templateToken = token;
  node.contentEditable = 'false';
  node.title = `Campo dinámico: ${token}`;
  node.textContent = resolveSample(key.trim());
  return node;
}

function makeQrNode(content) {
  const node = document.createElement('span');
  node.className = 'designer-atom designer-qr';
  node.dataset.designerToken = 'qr';
  node.dataset.qrTemplate = content.trim();
  node.contentEditable = 'false';
  node.title = `Código QR: ${content.trim()}`;
  node.textContent = `▦ QR · ${previewTokens(content.trim())}`;
  return node;
}

export class DocumentDesigner {
  constructor({ driver, onPrinterChange = () => {}, onTemplateChange = () => {}, onPrint = () => {}, onLog = () => {}, onToast = () => {} }) {
    this.driver = driver;
    this.onPrinterChange = onPrinterChange;
    this.onTemplateChange = onTemplateChange;
    this.onPrint = onPrint;
    this.onLog = onLog;
    this.onToast = onToast;
    this.canvas = document.querySelector('#designerCanvas');
    this.templateInput = document.querySelector('#ticketTemplate');
    this.printerSelect = document.querySelector('#designerPrinterSelect');
    this.paperWidthSelect = document.querySelector('#designerPaperWidth');
    this.savedRange = null;
    this.bind();
    const savedWidth = readPreference('printlink.paperWidth');
    if (['58', '80'].includes(savedWidth)) this.paperWidthSelect.value = savedWidth;
    this.canvas.dataset.paperWidth = this.paperWidthSelect.value;
    this.setTemplate(this.templateInput.value);
    void this.refreshPrinters();
  }

  bind() {
    this.templateInput.addEventListener('input', () => {
      this.canvas.innerHTML = renderDesignerHtml(this.templateInput.value);
      this.savedRange = null;
      this.onTemplateChange(this.templateInput.value);
    });
    this.canvas.addEventListener('input', () => this.syncFromCanvas());
    this.canvas.addEventListener('mouseup', () => this.captureSelection());
    this.canvas.addEventListener('keyup', () => this.captureSelection());
    this.canvas.addEventListener('focus', () => this.captureSelection());

    document.querySelector('.designer-toolbar').addEventListener('mousedown', event => {
      if (event.target.closest('button')) event.preventDefault();
    });
    document.querySelector('#designerBoldBtn').addEventListener('click', () => this.formatSelection('bold'));
    document.querySelector('#designerBigBtn').addEventListener('click', () => this.formatSelection('big'));
    document.querySelector('#designerCenterBtn').addEventListener('click', () => this.formatSelection('center'));
    document.querySelector('#designerDividerBtn').addEventListener('click', () => this.insertDivider());
    document.querySelector('#designerVariableBtn').addEventListener('click', () => {
      const key = document.querySelector('#designerVariableSelect').value;
      this.insertNode(makeVariableNode(key));
    });
    document.querySelector('#designerQrBtn').addEventListener('click', () => {
      const content = document.querySelector('#designerQrValue').value || '{{qr}}';
      this.insertNode(makeQrNode(content));
    });
    document.querySelector('#designerPrintBtn').addEventListener('click', () => this.onPrint());
    this.paperWidthSelect.addEventListener('change', event => {
      this.canvas.dataset.paperWidth = event.target.value;
      if (!writePreference('printlink.paperWidth', event.target.value)) {
        this.onToast('No se pudo guardar el ancho del papel; se aplicará solo durante esta sesión.');
      }
    });
    this.printerSelect.addEventListener('change', event => void this.selectPrinter(event.target.value));
    document.querySelector('#designerBluetoothBtn').addEventListener('click', () => void this.connectBluetooth());
    document.querySelector('#designerUsbBtn').addEventListener('click', () => void this.connectUsb());
    document.querySelector('#designerSerialBtn').addEventListener('click', () => void this.connectSerial());
    document.querySelector('#designerRawBtBtn').addEventListener('click', () => this.useRawBt());
  }

  setTemplate(template) {
    this.templateInput.value = String(template ?? '');
    this.canvas.innerHTML = renderDesignerHtml(this.templateInput.value);
  }

  syncFromCanvas() {
    const template = serializeDesignerCanvas(this.canvas);
    this.templateInput.value = template;
    this.onTemplateChange(template);
  }

  captureSelection() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (this.canvas.contains(range.commonAncestorContainer)) this.savedRange = range.cloneRange();
  }

  restoreSelection() {
    this.canvas.focus();
    const selection = window.getSelection();
    if (this.savedRange && this.canvas.contains(this.savedRange.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(this.savedRange);
      return selection.getRangeAt(0);
    }
    const range = document.createRange();
    range.selectNodeContents(this.canvas);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    return range;
  }

  formatSelection(kind) {
    this.restoreSelection();
    if (kind === 'bold') document.execCommand('bold');
    if (kind === 'big') document.execCommand('fontSize', false, '5');
    if (kind === 'center') document.execCommand('justifyCenter');
    this.captureSelection();
    this.syncFromCanvas();
  }

  insertNode(node) {
    const range = this.restoreSelection();
    range.deleteContents();
    range.insertNode(node);
    const spacer = document.createTextNode(' ');
    node.parentNode.insertBefore(spacer, node.nextSibling);
    range.setStartAfter(spacer);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    this.savedRange = range.cloneRange();
    this.syncFromCanvas();
  }

  insertDivider() {
    const range = this.restoreSelection();
    range.deleteContents();
    const before = document.createElement('br');
    const divider = document.createTextNode('────────────────────────');
    const after = document.createElement('br');
    const fragment = document.createDocumentFragment();
    fragment.append(before, divider, after);
    range.insertNode(fragment);
    range.setStartAfter(after);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    this.savedRange = range.cloneRange();
    this.syncFromCanvas();
  }

  async refreshPrinters() {
    if (!this.printerSelect) return;
    const previous = this.printerSelect.value;
    const devices = await this.driver.availableDevices();
    const options = [new Option('Selecciona una impresora…', '')];
    if (this.driver.connected) options.push(new Option(`${this.driver.name} · conectada`, 'current'));
    if (/Android/i.test(navigator.userAgent)) options.push(new Option('RawBT · Android', 'rawbt'));
    for (const device of devices) {
      const transport = { bluetooth: 'Bluetooth LE', usb: 'USB', serial: 'Serie' }[device.type] || device.type;
      const label = `${transport} · ${device.name}`;
      options.push(new Option(label, `device:${device.id}`));
    }
    this.printerSelect.replaceChildren(...options);
    const active = this.driver.connected ? 'current' : this.driver.mode === 'rawbt' ? 'rawbt' : '';
    this.printerSelect.value = active || (options.some(option => option.value === previous) ? previous : '');
    const status = document.querySelector('#designerPrinterStatus');
    status.textContent = this.driver.connected ? `Destino activo: ${this.driver.name}` : this.driver.mode === 'rawbt' ? 'Destino activo: RawBT en Android' : 'Conecta o elige una impresora autorizada.';
  }

  async selectPrinter(value) {
    if (value === 'current' || !value) return;
    if (value === 'rawbt') { await this.useRawBt(); return; }
    if (!value.startsWith('device:')) return;
    try {
      const device = await this.driver.connectAuthorizedDevice(value.slice(7));
      this.onPrinterChange('connected', device);
      this.onLog(`Impresora seleccionada desde el editor: ${device}.`, 'ok');
      await this.refreshPrinters();
    } catch (error) {
      this.onToast(error.message);
      await this.refreshPrinters();
    }
  }

  async connectBluetooth() {
    try {
      const name = await this.driver.connectBluetooth();
      this.onPrinterChange('connected', name);
      this.onLog(`Bluetooth conectado desde el editor: ${name}.`, 'ok');
      await this.refreshPrinters();
      this.onToast(`Impresora conectada: ${name}`);
    } catch (error) { this.onToast(error.message); }
  }

  async connectUsb() {
    try {
      const name = await this.driver.connectUsb();
      this.onPrinterChange('connected', name);
      this.onLog(`USB conectado desde el editor: ${name}.`, 'ok');
      await this.refreshPrinters();
      this.onToast(`Impresora conectada: ${name}`);
    } catch (error) { this.onToast(error.message); }
  }

  async connectSerial() {
    try {
      const name = await this.driver.connectSerial();
      this.onPrinterChange('connected', name);
      this.onLog(`Puerto serie conectado desde el editor: ${name} a ${this.driver.serialBaudRate} bps.`, 'ok');
      await this.refreshPrinters();
      this.onToast(`Impresora serie conectada: ${name}`);
    } catch (error) { this.onToast(error.message); }
  }

  async useRawBt() {
    if (!/Android/i.test(navigator.userAgent)) {
      this.onToast('RawBT requiere Android. Elige Bluetooth o USB en este dispositivo.');
      return;
    }
    if (this.driver.connected) await this.driver.disconnect();
    this.driver.mode = 'rawbt';
    this.onPrinterChange('rawbt', 'RawBT');
    await this.refreshPrinters();
    this.onToast('RawBT seleccionado como destino.');
  }
}
