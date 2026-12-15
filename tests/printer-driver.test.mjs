import assert from 'node:assert/strict';
import { PrinterDriver, renderEscPos } from '../printer-driver.js';

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const store = new Map();
globalThis.localStorage = {
  getItem(key) { return store.get(key) ?? null; },
  setItem(key, value) { store.set(key, String(value)); }
};

const payload = renderEscPos('[CENTER][B]Pedido {{numero}}[/B][/CENTER]\n[QR:{{qr}}]', { numero: 'A-12', qr: 'https://example.test/a-12' });
assert.deepEqual([...payload.slice(0, 2)], [0x1b, 0x40], 'inicia con ESC @');
const decoded = new TextDecoder().decode(payload);
assert.match(decoded, /Pedido A-12/);
assert.ok([...payload].includes(0x1d), 'incluye comandos ESC/POS de formato/QR');
assert.deepEqual([...payload.slice(-3)], [0x1d, 0x56, 0], 'mantiene el corte completo predeterminado');
const advanced = renderEscPos('[ALIGN:right]Total[FEED:3][CUT:PARTIAL][DRAWER]');
const advancedBytes = [...advanced];
assert.ok(advancedBytes.some((byte, index) => advancedBytes[index] === 0x1b && advancedBytes[index + 1] === 0x61 && advancedBytes[index + 2] === 2), 'alinea a la derecha');
assert.ok(advancedBytes.some((byte, index) => advancedBytes[index] === 0x1b && advancedBytes[index + 1] === 0x64 && advancedBytes[index + 2] === 3), 'alimenta líneas');
assert.ok(advancedBytes.some((byte, index) => advancedBytes[index] === 0x1d && advancedBytes[index + 1] === 0x56 && advancedBytes[index + 2] === 1), 'solicita corte parcial');
assert.ok(advancedBytes.some((byte, index) => advancedBytes[index] === 0x1b && advancedBytes[index + 1] === 0x70), 'incluye pulso para cajón');

const driver = new PrinterDriver();
driver.setBleProfile('18f0', '2af1');
assert.equal(store.get('printlink.bleService'), '000018f0-0000-1000-8000-00805f9b34fb');
assert.equal(store.get('printlink.bleCharacteristic'), '00002af1-0000-1000-8000-00805f9b34fb');
driver.setBleProfile('18f0', '2af1', 64);
assert.equal(driver.bleChunkSize, 64, 'guarda paquetes BLE configurables');
assert.equal(store.get('printlink.bleChunkSize'), '64');
assert.deepEqual(driver.bluetoothOptionalServices(), [
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb'
]);
assert.throws(() => driver.setBleProfile('bad-uuid', '2af1'), /UUID Bluetooth/);
assert.throws(() => driver.setBleProfile('18f0', '2af1', 99), /Tamaño de paquete BLE no válido/);
driver.mode = 'bluetooth';
assert.throws(() => driver.setBleProfile('18f0', '2af1'), /Desconecta/);
driver.mode = null;
driver.bleChunkSize = 20;

const chunks = [];
driver.mode = 'bluetooth';
driver.characteristic = {
  properties: { writeWithoutResponse: true },
  async writeValueWithoutResponse(chunk) { chunks.push(chunk.length); }
};
await driver.writeBluetooth(new Uint8Array(51));
assert.deepEqual(chunks, [20, 20, 11], 'fragmenta a un tamaño conservador de 20 bytes');

driver.bleChunkSize = 64;
chunks.length = 0;
await driver.writeBluetooth(new Uint8Array(51));
assert.deepEqual(chunks, [51], 'usa el tamaño BLE configurado por el usuario');

driver.mode = null;
const usableStorage = globalThis.localStorage;
globalThis.localStorage = { getItem() { const error = new Error('almacenamiento bloqueado'); error.name = 'SecurityError'; throw error; } };
const storageFallbackDriver = new PrinterDriver();
assert.equal(storageFallbackDriver.bleService, '0000ae30-0000-1000-8000-00805f9b34fb', 'usa el perfil BLE predeterminado si no se puede leer el almacenamiento');
globalThis.localStorage = usableStorage;

const usbListeners = [];
const usbWrites = [];
const usbDevice = {
  productName: 'USB de prueba',
  opened: false,
  configuration: { interfaces: [{ interfaceNumber: 2, alternates: [{ endpoints: [{ direction: 'out', endpointNumber: 5 }] }] }] },
  async open() { this.opened = true; },
  async claimInterface(number) { this.claimed = number; },
  async transferOut(endpoint, data) { usbWrites.push([endpoint, data.length]); return { status: 'ok' }; },
  async releaseInterface(number) { this.released = number; },
  async close() { this.opened = false; }
};
const brokenUsbDevice = {
  opened: false,
  configuration: { interfaces: [{ interfaceNumber: 1, alternates: [{ endpoints: [{ direction: 'in', endpointNumber: 3 }] }] }] },
  async open() { this.opened = true; },
  async close() { this.opened = false; this.closed = true; }
};
const requestedDevices = [usbDevice, brokenUsbDevice];
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    userAgent: 'Test',
    usb: {
      addEventListener(name, callback) { if (name === 'disconnect') usbListeners.push(callback); },
      async requestDevice() { return requestedDevices.shift(); }
    }
  }
});
const statuses = [];
const usbDriver = new PrinterDriver({ onStatus: (state, name) => statuses.push([state, name]) });
await usbDriver.connectUsb();
assert.equal(usbDriver.connected, true, 'USB abierto se informa como enlace activo');
await usbDriver.print('USB test');
assert.ok(usbWrites.some(([endpoint, size]) => endpoint === 5 && size > 0), 'transmite bytes al endpoint USB configurado');
usbListeners[0]({ device: usbDevice });
assert.equal(usbDriver.connected, false, 'el evento de desconexión física limpia el estado del enlace');
assert.equal(usbDriver.mode, null);
assert.deepEqual(statuses.at(-1), ['disconnected', '—']);

const brokenUsbDriver = new PrinterDriver();
await assert.rejects(brokenUsbDriver.connectUsb(), /No se encontró un endpoint USB de salida/);
assert.equal(brokenUsbDevice.opened, false, 'cierra el dispositivo si falla antes de reclamar un endpoint');
assert.equal(brokenUsbDevice.closed, true);
assert.equal(brokenUsbDriver.connected, false, 'una conexión fallida no se reporta como activa');

const serialListeners = [];
const serialWrites = [];
const serialPort = {
  readable: null,
  writable: null,
  getInfo() { return { usbVendorId: 0x1234, usbProductId: 0xabcd }; },
  async open(options) {
    this.openOptions = options;
    this.readable = {};
    this.writable = { getWriter: () => ({ async write(chunk) { serialWrites.push([...chunk]); }, releaseLock() {} }) };
  },
  async close() { this.closed = true; this.readable = null; this.writable = null; }
};
globalThis.navigator.serial = {
  addEventListener(name, callback) { if (name === 'disconnect') serialListeners.push(callback); },
  async getPorts() { return [serialPort]; },
  async requestPort() { return serialPort; }
};
const serialDriver = new PrinterDriver({ onStatus: (state, name) => statuses.push([state, name]) });
const serialDevices = await serialDriver.availableDevices();
assert.equal(serialDevices[0].type, 'serial', 'incluye puertos serie autorizados en la lista');
assert.match(serialDevices[0].name, /1234:abcd/i);
await serialDriver.connectAuthorizedDevice(serialDevices[0].id);
assert.equal(serialDriver.mode, 'serial');
assert.equal(serialPort.openOptions.baudRate, 9600);
assert.equal(serialPort.openOptions.dataBits, 8);
await serialDriver.print('[CENTER]Serie[/CENTER][CUT]');
assert.ok(serialWrites.flat().length > 8, 'transmite el ticket ESC/POS por el escritor serie');
await serialDriver.disconnect();
assert.equal(serialPort.closed, true, 'libera el puerto serie al desconectar');
assert.equal(serialDriver.connected, false);
assert.throws(() => serialDriver.setSerialBaudRate(12345), /Velocidad serie no compatible/);

if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
else delete globalThis.navigator;

console.log('OK: comandos ESC/POS avanzados, fragmentación BLE configurable, USB y Serie, desconexiones y liberación de recursos.');
