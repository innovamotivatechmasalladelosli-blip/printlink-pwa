const DEFAULTS = {
  bleService: '0000ae30-0000-1000-8000-00805f9b34fb',
  bleCharacteristic: '0000ae01-0000-1000-8000-00805f9b34fb'
};
const COMMON_BLE_SERVICES = [
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb'
];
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
  const tokens = String(template).split(/(\[\/?(?:B|BIG|CENTER)\]|\[QR:[\s\S]*?\])/gi);
  let bold = false, big = false, align = 'left';
  const setStyle = () => {
    chunks.push(bytes(ESC, 0x45, bold ? 1 : 0));
    chunks.push(bytes(GS, 0x21, big ? 0x11 : 0x00));
    chunks.push(bytes(ESC, 0x61, align === 'center' ? 1 : 0));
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
  chunks.push(bytes(ESC, 0x45, 0, GS, 0x21, 0, ESC, 0x61, 0, 10, 10, 10, GS, 0x56, 0x00));
  return concat(chunks);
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
    this.authorizedDevices = new Map();
    this.usbDisconnectHandler = event => {
      if (this.mode !== 'usb' || this.device !== event.device) return;
      this.device = null;
      this.usbEndpoint = null;
      this.usbInterface = null;
      this.mode = null;
      this.onStatus('disconnected', '—');
    };
    globalThis.navigator?.usb?.addEventListener?.('disconnect', this.usbDisconnectHandler);
  }

  get connected() { return Boolean(this.mode && this.mode !== 'rawbt'); }
  get name() { return this.device?.name || (this.mode === 'bluetooth' ? 'Impresora Bluetooth' : this.mode === 'usb' ? 'Impresora USB' : '—'); }

  setBleProfile(service, characteristic) {
    if (this.connected) throw new Error('Desconecta la impresora antes de cambiar su perfil BLE.');
    const nextService = normalizeUuid(service, 'El UUID del servicio');
    const nextCharacteristic = normalizeUuid(characteristic, 'El UUID de la característica');
    localStorage.setItem('printlink.bleService', nextService);
    localStorage.setItem('printlink.bleCharacteristic', nextCharacteristic);
    this.bleService = nextService;
    this.bleCharacteristic = nextCharacteristic;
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

  async print(template, data = {}) {
    const payload = renderEscPos(template, data);
    if (this.mode === 'bluetooth') return this.writeBluetooth(payload);
    if (this.mode === 'usb') return this.writeUsb(payload);
    throw new Error('Conecta una impresora BLE o USB, o selecciona RawBT para un envío manual desde Android.');
  }

  async writeBluetooth(payload) {
    const characteristic = this.characteristic;
    if (!characteristic) throw new Error('La impresora Bluetooth se desconectó.');
    const write = characteristic.properties?.writeWithoutResponse && characteristic.writeValueWithoutResponse
      ? characteristic.writeValueWithoutResponse.bind(characteristic)
      : characteristic.writeValueWithResponse?.bind(characteristic) || characteristic.writeValue?.bind(characteristic);
    if (!write) throw new Error('La característica BLE seleccionada no permite escritura. Revisa el perfil de la impresora.');
    const chunkSize = 20;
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
    this.device = null;
    this.characteristic = null;
    this.mode = null;
    this.onStatus('disconnected', '—');
  }
}
