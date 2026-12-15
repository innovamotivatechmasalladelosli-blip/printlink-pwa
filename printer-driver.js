const DEFAULTS = {
  bleService: '0000ae30-0000-1000-8000-00805f9b34fb',
  bleCharacteristic: '0000ae01-0000-1000-8000-00805f9b34fb',
  bleChunkSize: 20,
  serialBaudRate: 9600
};
const COMMON_BLE_SERVICES = [
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb'
];
const SERIAL_BAUD_RATES = new Set([9600, 19200, 38400, 57600, 115200]);
const BLE_CHUNK_SIZES = new Set([20, 64, 128, 182, 244]);
const encoder = new TextEncoder();
const ESC = 0x1b, GS = 0x1d;

function readPreference(key) {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}

function bytes(...values) { return new Uint8Array(values); }
function concat(chunks) {
  const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
function resolvePath(data, path) {
  return path.trim().split('.').reduce((value, key) => value == null ? '' : value[key], data) ?? '';
}
function normalizeUuid(value, label) {
  const uuid = String(value ?? '').trim().toLowerCase();
  if (!/^(?:[0-9a-f]{4}|[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(uuid)) {
    throw new Error(`${label} debe ser un UUID Bluetooth de 16, 32 o 128 bits.`);
  }
  if (uuid.length === 4) return `0000${uuid}-0000-1000-8000-00805f9b34fb`;
  if (uuid.length === 8) return `${uuid}-0000-1000-8000-00805f9b34fb`;
  return uuid;
}

function qrCommands(value) {
  const data = encoder.encode(String(value ?? '').trim());
  if (!data.length || data.length > 700) return [];
  const length = data.length + 3;
  const pL = length & 0xff, pH = (length >> 8) & 0xff;
  return [
    bytes(GS, 0x28, 0x6b, 4, 0, 49, 65, 50, 0),
    bytes(GS, 0x28, 0x6b, 3, 0, 49, 67, 6),
    bytes(GS, 0x28, 0x6b, 3, 0, 49, 69, 48),
    concat([bytes(GS, 0x28, 0x6b, pL, pH, 49, 80, 48), data]),
    bytes(GS, 0x28, 0x6b, 3, 0, 49, 81, 48),
    bytes(10)
  ];
}

export function renderEscPos(template, data = {}) {
  const chunks = [bytes(ESC, 0x40)];
  const sourceTemplate = String(template);
  const tokens = sourceTemplate.split(/(\[\/?(?:B|BIG|CENTER)\]|\[ALIGN:(?:LEFT|CENTER|RIGHT)\]|\[FEED:\d{1,2}\]|\[CUT(?::PARTIAL)?\]|\[DRAWER\]|\[QR:[\s\S]*?\])/gi);
  const hasExplicitCut = /\[CUT(?::PARTIAL)?\]/i.test(sourceTemplate);
  let bold = false, big = false, align = 'left';
  const setStyle = () => {
    chunks.push(bytes(ESC, 0x45, bold ? 1 : 0));
    chunks.push(bytes(GS, 0x21, big ? 0x11 : 0x00));
    chunks.push(bytes(ESC, 0x61, align === 'center' ? 1 : align === 'right' ? 2 : 0));
  };
  for (const token of tokens) {
    if (!token) continue;
    const upper = token.toUpperCase();
    if (upper === '[B]') { bold = true; setStyle(); continue; }
    if (upper === '[/B]') { bold = false; setStyle(); continue; }
    if (upper === '[BIG]') { big = true; setStyle(); continue; }
    if (upper === '[/BIG]') { big = false; setStyle(); continue; }
    if (upper === '[CENTER]') { align = 'center'; setStyle(); continue; }
    if (upper === '[/CENTER]') { align = 'left'; setStyle(); continue; }
    const alignMatch = token.match(/^\[ALIGN:(LEFT|CENTER|RIGHT)\]$/i);
    if (alignMatch) {
      align = alignMatch[1].toLowerCase();
      setStyle();
      continue;
    }
    const feedMatch = token.match(/^\[FEED:(\d{1,2})\]$/i);
    if (feedMatch) {
      chunks.push(bytes(ESC, 0x64, Math.min(20, Number(feedMatch[1]))));
      continue;
    }
    if (upper === '[CUT]' || upper === '[CUT:PARTIAL]') {
      chunks.push(bytes(GS, 0x56, upper === '[CUT:PARTIAL]' ? 1 : 0));
      continue;
    }
    if (upper === '[DRAWER]') {
      chunks.push(bytes(ESC, 0x70, 0, 50, 250));
      continue;
    }
    const qrMatch = token.match(/^\[QR:([\s\S]*?)\]$/i);
    if (qrMatch) {
      const qrValue = qrMatch[1].replace(/{{\s*([^{}]+)\s*}}/g, (_match, key) => String(resolvePath(data, key)));
      chunks.push(...qrCommands(qrValue));
      continue;
    }
    const expanded = token.replace(/{{\s*([^{}]+)\s*}}/g, (_match, key) => {
      const value = resolvePath(data, key);
      if (value && typeof value === 'object') return JSON.stringify(value);
      return String(value);
    });
    chunks.push(encoder.encode(expanded));
  }
  chunks.push(bytes(ESC, 0x45, 0, GS, 0x21, 0, ESC, 0x61, 0, 10, 10, 10));
  if (!hasExplicitCut) chunks.push(bytes(GS, 0x56, 0));
  return concat(chunks);
}

function serialPortName(port, index) {
  const info = port.getInfo?.() || {};
  if (info.usbVendorId != null) {
    const vendor = Number(info.usbVendorId).toString(16).padStart(4, '0');
    const product = Number(info.usbProductId || 0).toString(16).padStart(4, '0');
    return `Puerto serie USB ${vendor}:${product}`;
  }
  return `Puerto serie autorizado ${index + 1}`;
}

export class PrinterDriver {
  constructor({ onStatus = () => {} } = {}) {
    this.onStatus = onStatus;
    this.mode = null;
    this.device = null;
    this.characteristic = null;
    this.usbEndpoint = null;
    this.usbInterface = null;
    this.bleService = readPreference('printlink.bleService') || DEFAULTS.bleService;
    this.bleCharacteristic = readPreference('printlink.bleCharacteristic') || DEFAULTS.bleCharacteristic;
    const storedChunkSize = Number(readPreference('printlink.bleChunkSize'));
    this.bleChunkSize = BLE_CHUNK_SIZES.has(storedChunkSize) ? storedChunkSize : DEFAULTS.bleChunkSize;
    const storedBaudRate = Number(readPreference('printlink.serialBaudRate'));
    this.serialBaudRate = SERIAL_BAUD_RATES.has(storedBaudRate) ? storedBaudRate : DEFAULTS.serialBaudRate;
    this.authorizedDevices = new Map();
    this.usbDisconnectHandler = event => {
      if (this.mode !== 'usb' || this.device !== event.device) return;
      this.device = null;
      this.usbEndpoint = null;
      this.usbInterface = null;
      this.mode = null;
      this.onStatus('disconnected', '—');
    };
    this.serialDisconnectHandler = event => {
      if (this.mode !== 'serial' || (this.device !== event.target && this.device !== event.port)) return;
      this.device = null;
      this.mode = null;
      this.onStatus('disconnected', '—');
    };
    globalThis.navigator?.usb?.addEventListener?.('disconnect', this.usbDisconnectHandler);
    globalThis.navigator?.serial?.addEventListener?.('disconnect', this.serialDisconnectHandler);
  }

  get connected() { return Boolean(this.mode && this.mode !== 'rawbt'); }
  get name() { return this.device?.name || (this.mode === 'bluetooth' ? 'Impresora Bluetooth' : this.mode === 'usb' ? 'Impresora USB' : this.mode === 'serial' ? 'Impresora serie' : '—'); }

  setBleProfile(service, characteristic, chunkSize = this.bleChunkSize) {
    if (this.connected) throw new Error('Desconecta la impresora antes de cambiar su perfil BLE.');
    const nextService = normalizeUuid(service, 'El UUID del servicio');
    const nextCharacteristic = normalizeUuid(characteristic, 'El UUID de la característica');
    const nextChunkSize = Number(chunkSize);
    if (!BLE_CHUNK_SIZES.has(nextChunkSize)) throw new Error('Tamaño de paquete BLE no válido. Elige 20, 64, 128, 182 o 244 bytes.');
    localStorage.setItem('printlink.bleService', nextService);
    localStorage.setItem('printlink.bleCharacteristic', nextCharacteristic);
    localStorage.setItem('printlink.bleChunkSize', String(nextChunkSize));
    this.bleService = nextService;
    this.bleCharacteristic = nextCharacteristic;
    this.bleChunkSize = nextChunkSize;
  }

  setSerialBaudRate(value) {
    if (this.mode === 'serial') throw new Error('Desconecta el puerto serie antes de cambiar la velocidad.');
    const baudRate = Number(value);
    if (!SERIAL_BAUD_RATES.has(baudRate)) throw new Error('Velocidad serie no compatible. Elige una de las opciones disponibles.');
    try { globalThis.localStorage?.setItem('printlink.serialBaudRate', String(baudRate)); }
    catch (error) { throw new Error(`No se pudo guardar la velocidad serie: ${error.message}`); }
    this.serialBaudRate = baudRate;
  }

  bluetoothOptionalServices() {
    return [...new Set([...COMMON_BLE_SERVICES, this.bleService])];
  }

  async availableDevices() {
    this.authorizedDevices.clear();
    const devices = [];
    if (navigator.bluetooth?.getDevices) {
      try {
        const bluetoothDevices = await navigator.bluetooth.getDevices();
        bluetoothDevices.forEach((device, index) => {
          const id = `bluetooth:${device.id || index}`;
          this.authorizedDevices.set(id, { type: 'bluetooth', device });
          devices.push({ id, type: 'bluetooth', name: device.name || 'Impresora Bluetooth' });
        });
      } catch {}
    }
    if (navigator.usb?.getDevices) {
      try {
        const usbDevices = await navigator.usb.getDevices();
        usbDevices.forEach((device, index) => {
          const id = `usb:${device.vendorId}:${device.productId}:${device.serialNumber || index}`;
          this.authorizedDevices.set(id, { type: 'usb', device });
          devices.push({ id, type: 'usb', name: device.productName || `USB ${device.vendorId}:${device.productId}` });
        });
      } catch {}
    }
    if (navigator.serial?.getPorts) {
      try {
        const ports = await navigator.serial.getPorts();
        ports.forEach((device, index) => {
          const id = `serial:${index}`;
          this.authorizedDevices.set(id, { type: 'serial', device });
          devices.push({ id, type: 'serial', name: serialPortName(device, index) });
        });
      } catch {}
    }
    return devices;
  }

  async connectAuthorizedDevice(id) {
    const entry = this.authorizedDevices.get(id);
    if (!entry) throw new Error('La impresora autorizada ya no está disponible. Actualiza la lista e inténtalo de nuevo.');
    const { type, device } = entry;
    if (this.device && this.device !== device) await this.disconnect();
    if (type === 'bluetooth') {
      if (this.device === device && this.mode === 'bluetooth' && device.gatt?.connected) return this.name;
      if (!device.gatt) throw new Error('La impresora Bluetooth no está disponible. Vuelve a vincularla.');
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(this.bleService);
      const characteristic = await service.getCharacteristic(this.bleCharacteristic);
      this.device = device;
      this.characteristic = characteristic;
      this.mode = 'bluetooth';
      this.onStatus('connected', this.name);
      this.watchBluetoothDisconnect(device);
      return this.name;
    }
    if (type === 'serial') return this.openSerialPort(device);
    if (this.device === device && this.mode === 'usb' && device.opened) return this.name;
    return this.openUsbDevice(device);
  }

  async openUsbDevice(device) {
    let claimedInterface = null;
    try {
      await device.open();
      if (!device.configuration) await device.selectConfiguration(1);
      const { endpoint, iface } = this.findUsbOutput(device);
      if (!endpoint || !iface) throw new Error('No se encontró un endpoint USB de salida.');
      await device.claimInterface(iface.interfaceNumber);
      claimedInterface = iface.interfaceNumber;
      this.device = device;
      this.usbEndpoint = endpoint.endpointNumber;
      this.usbInterface = iface.interfaceNumber;
      this.mode = 'usb';
      this.onStatus('connected', this.name);
      return this.name;
    } catch (error) {
      if (claimedInterface !== null) {
        try { await device.releaseInterface(claimedInterface); } catch {}
      }
      if (device.opened) {
        try { await device.close(); } catch {}
      }
      if (this.device === device) {
        this.device = null;
        this.usbEndpoint = null;
        this.usbInterface = null;
        this.mode = null;
      }
      throw error;
    }
  }

  async openSerialPort(port) {
    if (this.device === port && this.mode === 'serial' && port.readable && port.writable) return this.name;
    let openedHere = false;
    try {
      if (!port.readable || !port.writable) {
        await port.open({ baudRate: this.serialBaudRate, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
        openedHere = true;
      }
      if (!port.writable) throw new Error('El puerto serie no ofrece un canal de escritura. Revisa el controlador y el perfil del dispositivo.');
      this.device = port;
      this.mode = 'serial';
      this.onStatus('connected', this.name);
      return this.name;
    } catch (error) {
      if (openedHere) { try { await port.close(); } catch {} }
      if (this.device === port) { this.device = null; this.mode = null; }
      if (error.name === 'NetworkError') throw new Error('No se pudo abrir el puerto. Desconecta otras apps que lo estén usando y revisa la velocidad configurada.');
      throw error;
    }
  }

  findUsbOutput(device) {
    for (const iface of device.configuration.interfaces) {
      for (const alternate of iface.alternates) {
        const endpoint = alternate.endpoints.find(item => item.direction === 'out');
        if (endpoint) return { endpoint, iface };
      }
    }
    return {};
  }

  watchBluetoothDisconnect(device) {
    device.addEventListener('gattserverdisconnected', () => {
      if (this.device === device) {
        this.mode = null;
        this.characteristic = null;
        this.onStatus('disconnected', '—');
      }
    }, { once: true });
  }

  async connectBluetooth() {
    if (!navigator.bluetooth) throw new Error('Web Bluetooth no está disponible en este navegador. Prueba Chrome o Edge en HTTPS.');
    const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: this.bluetoothOptionalServices() });
    if (this.device === device && this.mode === 'bluetooth' && device.gatt?.connected) return this.name;
    if (this.device && this.device !== device) await this.disconnect();
    try {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(this.bleService);
      const characteristic = await service.getCharacteristic(this.bleCharacteristic);
      this.device = device;
      this.characteristic = characteristic;
      this.mode = 'bluetooth';
      this.onStatus('connected', this.name);
      this.watchBluetoothDisconnect(device);
      return this.name;
    } catch (error) {
      if (device.gatt?.connected) device.gatt.disconnect();
      if (error.name === 'NotFoundError') throw new Error(`No se encontró el servicio/característica ${this.bleService} / ${this.bleCharacteristic}. Revisa el perfil BLE del fabricante.`);
      throw error;
    }
  }

  async connectUsb() {
    if (!navigator.usb) throw new Error('WebUSB no está disponible en este navegador. Prueba Chrome o Edge en HTTPS.');
    const device = await navigator.usb.requestDevice({ filters: [] });
    if (this.device === device && this.mode === 'usb' && device.opened) return this.name;
    if (this.device && this.device !== device) await this.disconnect();
    return this.openUsbDevice(device);
  }

  async connectSerial() {
    if (!navigator.serial) throw new Error('Web Serial no está disponible en este navegador. Prueba Chrome o Edge en escritorio y sirve la app desde HTTPS.');
    const port = await navigator.serial.requestPort({ filters: [] });
    if (this.device && this.device !== port) await this.disconnect();
    return this.openSerialPort(port);
  }

  async print(template, data = {}) {
    const payload = renderEscPos(template, data);
    if (this.mode === 'bluetooth') return this.writeBluetooth(payload);
    if (this.mode === 'usb') return this.writeUsb(payload);
    if (this.mode === 'serial') return this.writeSerial(payload);
    throw new Error('Conecta una impresora BLE, USB o Serie, o selecciona RawBT para un envío manual desde Android.');
  }

  async writeBluetooth(payload) {
    const characteristic = this.characteristic;
    if (!characteristic) throw new Error('La impresora Bluetooth se desconectó.');
    const write = characteristic.properties?.writeWithoutResponse && characteristic.writeValueWithoutResponse
      ? characteristic.writeValueWithoutResponse.bind(characteristic)
      : characteristic.writeValueWithResponse?.bind(characteristic) || characteristic.writeValue?.bind(characteristic);
    if (!write) throw new Error('La característica BLE seleccionada no permite escritura. Revisa el perfil de la impresora.');
    const chunkSize = this.bleChunkSize;
    for (let offset = 0; offset < payload.length; offset += chunkSize) {
      if (this.characteristic !== characteristic) throw new Error('La impresora Bluetooth se desconectó durante el envío.');
      await write(payload.slice(offset, offset + chunkSize));
      if (offset + chunkSize < payload.length) await new Promise(resolve => setTimeout(resolve, 12));
    }
  }

  async writeUsb(payload) {
    if (!this.device?.opened) throw new Error('La impresora USB se desconectó.');
    for (let offset = 0; offset < payload.length; offset += 512) {
      const result = await this.device.transferOut(this.usbEndpoint, payload.slice(offset, offset + 512));
      if (result.status !== 'ok') throw new Error(`Error de envío USB: ${result.status}`);
    }
  }

  async writeSerial(payload) {
    const port = this.device;
    if (this.mode !== 'serial' || !port?.writable) throw new Error('La impresora serie se desconectó.');
    const writer = port.writable.getWriter();
    try {
      for (let offset = 0; offset < payload.length; offset += 1024) {
        if (this.device !== port || this.mode !== 'serial') throw new Error('La impresora serie se desconectó durante el envío.');
        await writer.write(payload.slice(offset, offset + 1024));
      }
    } finally { writer.releaseLock(); }
  }

  async printViaRawBT(template, data = {}) {
    const payload = renderEscPos(template, data);
    let binary = '';
    for (let i = 0; i < payload.length; i += 0x8000) binary += String.fromCharCode(...payload.subarray(i, i + 0x8000));
    const base64 = btoa(binary);
    this.mode = 'rawbt';
    this.onStatus('rawbt', 'RawBT');
    location.href = `rawbt:base64,${base64}`;
  }

  async disconnect() {
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    if (this.mode === 'usb' && this.device?.opened) {
      try { await this.device.releaseInterface(this.usbInterface); } catch {}
      try { await this.device.close(); } catch {}
    }
    if (this.mode === 'serial' && this.device?.close) {
      try { await this.device.close(); } catch {}
    }
    this.device = null;
    this.characteristic = null;
    this.mode = null;
    this.onStatus('disconnected', '—');
  }
}
