interface Prefix {
  next: Map<string, Prefix>;
  replacement?: string;
}

export interface VaultStreamRedactor {
  push(chunk: string): string;
  flush(): string;
}

interface SealedValue {
  redactShort?: boolean;
  envVar: string;
  encryptedValue: string;
}

interface Pattern {
  redactShort?: boolean;
  envVar: string;
  value: string;
}

export interface VaultRedactionCrypto {
  decrypt(ciphertext: string): string;
  encrypt(text: string): string;
}

interface RedactionUpdate {
  addition?: { sealed: SealedValue; next: RedactionUpdate };
}

/** Only ciphertext is reachable from an idle stream, including updates since its last read. */
export class VaultRedactionFeed {
  private tail: RedactionUpdate = {};

  added(sealed: SealedValue): void {
    const next: RedactionUpdate = {};
    this.tail.addition = { sealed, next };
    this.tail = next;
  }

  snapshot(sealed: SealedValue[], crypto: VaultRedactionCrypto): VaultRedactionSnapshot {
    return new VaultRedactionSnapshot(sealed, this.tail, crypto);
  }
}

/** This matching trie is local to one call. No plaintext dictionary survives between events. */
function mask(text: string, patterns: Pattern[], final: boolean): { output: string; tail: string } {
  const root: Prefix = { next: new Map() };
  for (const { value, envVar, redactShort } of patterns) {
    if (!value || (!redactShort && value.length < 6) || !text.includes(final ? value : value[0]))
      continue;
    let node = root;
    for (let i = 0; i < value.length; i++) {
      let child = node.next.get(value[i]);
      if (!child) {
        child = { next: new Map() };
        node.next.set(value[i], child);
      }
      node = child;
    }
    node.replacement ??= `[REDACTED:${envVar}]`;
  }
  if (!root.next.size) return { output: text, tail: '' };
  let output = '';
  let literalStart = 0;
  for (let start = 0; start < text.length; start++) {
    let node = root;
    let at = start;
    let matchedEnd = start;
    let replacement = '';
    while (at < text.length) {
      const child = node.next.get(text[at]);
      if (!child) break;
      node = child;
      at++;
      if (node.replacement) {
        replacement = node.replacement;
        matchedEnd = at;
      }
    }
    if (!final && at === text.length && node.next.size) {
      return { output: output + text.slice(literalStart, start), tail: text.slice(start) };
    }
    if (replacement) {
      output += text.slice(literalStart, start) + replacement;
      literalStart = matchedEnd;
      start = matchedEnd - 1;
    }
  }
  return { output: output + text.slice(literalStart), tail: '' };
}

export class VaultRedactionSnapshot {
  private packed?: string;

  constructor(
    private readonly sealed: SealedValue[],
    private updates: RedactionUpdate,
    private readonly crypto: VaultRedactionCrypto
  ) {}

  private patterns(): Pattern[] {
    while (this.updates.addition) {
      const { sealed, next } = this.updates.addition;
      this.sealed.push(sealed);
      this.updates = next;
    }
    // The aggregate remains encrypted between events. Rotation decrypts only new entries
    // and the existing aggregate. Ordinary reads require one OS decryption.
    let patterns: Pattern[] = [];
    if (this.packed) {
      try {
        patterns = JSON.parse(this.crypto.decrypt(this.packed)) as Pattern[];
      } catch {
        throw new Error('Secure credential storage is unavailable.');
      }
    }
    if (!this.sealed.length) return patterns;
    for (const { envVar, encryptedValue, redactShort } of this.sealed) {
      patterns.push({ envVar, value: this.crypto.decrypt(encryptedValue), redactShort });
    }
    if (patterns.length > 1) {
      this.packed = this.crypto.encrypt(JSON.stringify(patterns));
      this.sealed.length = 0;
    }
    return patterns;
  }

  withOutputRedactor<T>(scan: (maskText: (text: string) => string) => T): T {
    const patterns = this.patterns();
    try {
      return scan((text) => mask(text, patterns, true).output);
    } finally {
      patterns.length = 0;
    }
  }

  redact(text: string): string {
    return mask(text, this.patterns(), true).output;
  }

  stream(): VaultStreamRedactor {
    let sealedTail: string | undefined;
    const consume = (chunk: string, final: boolean): string => {
      if (!chunk && !sealedTail) return '';
      try {
        const text = sealedTail
          ? (JSON.parse(this.crypto.decrypt(sealedTail)) as string) + chunk
          : chunk;
        const { output, tail } = mask(text, this.patterns(), final);
        // UTF-16 permits a chunk to end on a lone surrogate. JSON preserves it through UTF-8 storage.
        sealedTail = tail ? this.crypto.encrypt(JSON.stringify(tail)) : undefined;
        return output;
      } catch {
        sealedTail = undefined;
        return '[REDACTED]';
      }
    };
    return { push: (chunk) => consume(chunk, false), flush: () => consume('', true) };
  }
}
