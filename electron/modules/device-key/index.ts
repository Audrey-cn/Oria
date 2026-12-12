export { registerDeviceKeyIpc } from './ipc';
export {
  getDeviceKey,
  generateDeviceKey,
  rotateDeviceKey,
  signPayload,
  verifySignature,
} from './service';
export type { DeviceKeyPair } from './service';
