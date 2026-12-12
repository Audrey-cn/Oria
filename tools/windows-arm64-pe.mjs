export function isWindowsArm64Pe(binary) {
  if (binary.length < 64 || binary.toString('ascii', 0, 2) !== 'MZ') return false;
  const peOffset = binary.readUInt32LE(60);
  return (
    peOffset >= 64 &&
    peOffset + 6 <= binary.length &&
    binary.readUInt32LE(peOffset) === 0x00004550 &&
    binary.readUInt16LE(peOffset + 4) === 0xaa64
  );
}
