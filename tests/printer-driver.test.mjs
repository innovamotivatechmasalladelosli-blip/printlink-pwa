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

const driver = new PrinterDriver();
driver.setBleProfile('18f0', '2af1');
assert.equal(store.get('printlink.bleService'), '000018f0-0000-1000-8000-00805f9b34fb');
assert.equal(store.get('printlink.bleCharacteristic'), '00002af1-0000-1000-8000-00805f9b34fb');
assert.deepEqual(driver.bluetoothOptionalServices(), [
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb'
]);
assert.throws(() => driver.setBleProfile('bad-uuid', '2af1'), /UUID Bluetooth/);
driver.mode = 'bluetooth';
assert.throws(() => driver.setBleProfile('18f0', '2af1'), /Desconecta/);
driver.mode = null;

const chunks = [];
driver.mode = 'bluetooth';
driver.characteristic = {
  properties: { writeWithoutResponse: true },
  async writeValueWithoutResponse(chunk) { chunks.push(chunk.length); }
};
await driver.writeBluetooth(new Uint8Array(51));
assert.deepEqual(chunks, [20, 20, 11], 'fragmenta a un tamaño conservador de 20 bytes');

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

if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
else delete globalThis.navigator;

console.log('OK: ESC/POS, BLE fragmentado, USB aceptado y desconectado, y cierre de recursos tras fallos.');
