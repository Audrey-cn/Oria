/**
 * Uint8Array → base64。分块 String.fromCharCode（0x8000/块）避免大缓冲区
 * 一次性 spread 超出调用栈上限（VoiceSettingsSection 旧实现的隐患）。
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
