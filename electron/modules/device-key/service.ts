import { randomBytes, createHmac } from 'node:crypto';
import { safeStorage, app } from 'electron';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';

export interface DeviceKeyPair {
  deviceId: string;
  deviceKey: string;
  enrollmentKey: string;
  createdAt: number;
  lastUsedAt: number | null;
}

const DEVICE_KEY_FILE = 'device-key.json';

function deviceKeyPath(): string {
  return join(app.getPath('userData'), DEVICE_KEY_FILE);
}

function encrypt(data: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.encryptString(data).toString('base64');
  }
  throw new Error('Secure storage is not available on this device. Device keys were not saved.');
}

function decrypt(data: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.decryptString(Buffer.from(data, 'base64'));
  }
  throw new Error('Secure storage is not available on this device. Device keys cannot be read.');
}

function saveKeyPair(pair: DeviceKeyPair): void {
  const payload = {
    deviceId: pair.deviceId,
    encryptedKey: encrypt(pair.deviceKey),
    enrollmentKey: encrypt(pair.enrollmentKey),
    createdAt: pair.createdAt,
    lastUsedAt: pair.lastUsedAt,
  };
  writeFileSync(deviceKeyPath(), JSON.stringify(payload, null, 2), 'utf-8');
}

export function generateDeviceKey(): DeviceKeyPair {
  const deviceId = randomBytes(16).toString('hex');
  const deviceKey = randomBytes(32).toString('hex');
  const enrollmentKey = randomBytes(32).toString('hex');
  const pair: DeviceKeyPair = {
    deviceId,
    deviceKey,
    enrollmentKey,
    createdAt: Date.now(),
    lastUsedAt: null,
  };
  saveKeyPair(pair);
  return pair;
}

export function getDeviceKey(): DeviceKeyPair | null {
  const file = deviceKeyPath();
  if (!existsSync(file)) return null;
  try {
    const payload = JSON.parse(readFileSync(file, 'utf-8'));
    return {
      deviceId: payload.deviceId,
      deviceKey: decrypt(payload.encryptedKey),
      enrollmentKey: decrypt(payload.enrollmentKey),
      createdAt: payload.createdAt,
      lastUsedAt: payload.lastUsedAt ?? null,
    };
  } catch {
    return null;
  }
}

export function signPayload(payload: string): string {
  const pair = getDeviceKey();
  if (!pair) throw new Error('No device key found. Generate one first.');
  const signature = createHmac('sha256', pair.deviceKey).update(payload).digest('hex');
  pair.lastUsedAt = Date.now();
  saveKeyPair(pair);
  return signature;
}

export function verifySignature(payload: string, signature: string): boolean {
  try {
    const expected = signPayload(payload);
    return expected === signature;
  } catch {
    return false;
  }
}

export function rotateDeviceKey(): DeviceKeyPair {
  return generateDeviceKey();
}
