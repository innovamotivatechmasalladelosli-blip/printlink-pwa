import assert from 'node:assert/strict';
import { PrinterDriver, renderEscPos } from '../printer-driver.js';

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

console.log('OK: plantilla ESC/POS, perfil BLE local y envío Bluetooth fragmentado.');
