/** Parse one model-authored JSON value before using it for a decision.
 * Duplicate field names and non-finite numbers cannot be recovered safely.
 * Undefined means the caller must reject the value or try a lossless repair.
 */
export function parseModelJson(src: string): unknown {
  try {
    // JSON.parse silently overwrites duplicate (including escaped) keys.
    // Every object member in valid JSON has exactly one unquoted colon.
    // Compare that count with the surviving members, across nested objects.
    let members = 0;
    const parsed: unknown = JSON.parse(src, (_key, value: unknown) => {
      if (typeof value === 'number' && !Number.isFinite(value))
        throw new Error('Non-finite JSON number');
      if (value && typeof value === 'object' && !Array.isArray(value))
        members += Object.keys(value).length;
      return value;
    });
    let quoted = false;
    for (let i = 0; i < src.length; i += 1) {
      if (quoted && src[i] === '\\') i += 1;
      else if (src[i] === '"') quoted = !quoted;
      else if (!quoted && src[i] === ':') members -= 1;
    }
    if (members !== 0) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}
