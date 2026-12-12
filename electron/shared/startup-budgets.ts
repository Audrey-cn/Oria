// The direct launch includes Python imports and ticket minting, the owner's
// 45 s ensure call and the initial WebSocket upgrade. A ready event always
// releases the gate immediately. These are upper bounds, never minimum delays.
export const GATEWAY_UPGRADE_MS = 15_000;
export const GATEWAY_STARTUP_MS = 15_000 + 45_000 + GATEWAY_UPGRADE_MS;
export const STARTUP_RECOVERY_MS = 5_000;
