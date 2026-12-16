// Shared test environment polyfills for jsdom.

import { vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { useEffect, useRef } from 'react';
import {
  ReadableStream as NodeReadableStream,
  TransformStream as NodeTransformStream,
} from 'node:stream/web';
import { TextDecoder, TextEncoder } from 'node:util';
import type { ReactNode } from 'react';

// jsdom lacks the secure-context WebCrypto digest used for local task receipts.
if (globalThis.crypto && !globalThis.crypto.subtle) {
  Object.defineProperty(globalThis.crypto, 'subtle', {
    value: webcrypto.subtle,
    configurable: true,
  });
}

class MemoryStorage implements Storage {
  private values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  clear() {
    this.values.clear();
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  key(index: number) {
    return Array.from(this.values.keys())[index] ?? null;
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  setItem(key: string, value: string) {
    this.values.set(key, String(value));
  }
}

// Reading Node's lazy Web Storage accessor without a configured file emits a
// warning and can leak state across tests. Keep jsdom's own storage untouched.
if (typeof window === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', {
    value: new MemoryStorage(),
    writable: true,
    configurable: true,
  });
}

// vmThreads keeps one VM realm per worker and omits Node's web-stream globals.
// PDF.js streams attachment text and MCP transports transform event streams.
if (!globalThis.ReadableStream) {
  globalThis.ReadableStream = NodeReadableStream as unknown as typeof ReadableStream;
}
if (!globalThis.TransformStream) {
  globalThis.TransformStream = NodeTransformStream as unknown as typeof TransformStream;
}

// jsdom can replace the process encoders with a different realm's classes;
// esbuild validates this exact invariant at import time.
const encoderProbe = new TextEncoder().encode('');
if (!(encoderProbe instanceof Uint8Array)) {
  globalThis.TextEncoder = TextEncoder;
  globalThis.TextDecoder = TextDecoder;
  globalThis.Uint8Array = encoderProbe.constructor as Uint8ArrayConstructor;
}

// React 19 warns and skips act() flushing unless the environment opts in.
// Declare it once here so every spec gets act() support, not just the ones
// that remember to set the flag themselves.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Host trees have no real DOM, so portal mounting always crashes.
// Render children inline so GlobalConfirmDialog and similar portals work.
vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  // Keep portals inline for in-memory host trees and React server
  // rendering, but preserve the real DOM contract when a test renders through
  // react-dom/client.
  const patched = {
    ...actual,
    createPortal: (children: ReactNode, container: Element, key?: string) => {
      const stack = new Error().stack ?? '';
      if (
        container instanceof HTMLElement &&
        !stack.includes('react-reconciler') &&
        !stack.includes('react-dom-server')
      ) {
        return actual.createPortal(children, container, key);
      }
      return children;
    },
  };
  return { ...patched, default: patched };
});

// motion/react drives real DOM measurements and listeners. The UI tests often
// inspect host trees, so replace animated hosts with inert equivalents
// while preserving tags, props, and children for assertions.
vi.mock('motion/react', () => ({
  AnimatePresence: ({
    children,
    onExitComplete,
  }: {
    children?: ReactNode;
    onExitComplete?: () => void;
  }) => {
    const hadChildRef = useRef(false);
    const hasChild = Array.isArray(children) ? children.length > 0 : Boolean(children);
    useEffect(() => {
      if (hasChild) {
        hadChildRef.current = true;
      } else if (hadChildRef.current) {
        hadChildRef.current = false;
        onExitComplete?.();
      }
    });
    return children;
  },
  MotionConfig: ({ children }: { children?: ReactNode }) => children,
  motion: new Proxy(
    {},
    {
      get: (_target, tag: string | symbol) =>
        typeof tag === 'string' && /^[a-z][a-z0-9-]*$/i.test(tag) ? tag : 'div',
    }
  ),
  Reorder: {
    Group: 'div',
    Item: 'div',
  },
  useDragControls: () => ({ start: () => undefined }),
  useReducedMotion: () => true,
}));

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

// Static source-contract tests derive repository paths with import.meta.url.
// jsdom gives those modules an http URL, so translate that common case too.
vi.mock('node:url', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:url')>();
  const patchedFileURLToPath = (value: URL | string) => {
    try {
      return actual.fileURLToPath(value);
    } catch (error) {
      const url = value instanceof URL ? value : new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw error;
      const pathname = decodeURIComponent(url.pathname);
      const virtualPrefix = '/out/main/index.mjs';
      const modulePath =
        pathname === virtualPrefix || pathname.startsWith(`${virtualPrefix}/`)
          ? pathname.slice(virtualPrefix.length)
          : pathname;
      return `${process.cwd()}${modulePath}`;
    }
  };
  const patched = { ...actual, fileURLToPath: patchedFileURLToPath };
  return { ...patched, default: patched };
});

if (typeof window !== 'undefined' && !window.ResizeObserver) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  window.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

if (typeof window !== 'undefined' && !window.IntersectionObserver) {
  class IntersectionObserverStub {
    root = null;
    rootMargin = '';
    thresholds: readonly number[] = [];
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  window.IntersectionObserver = IntersectionObserverStub as unknown as typeof IntersectionObserver;
}

if (typeof HTMLCanvasElement !== 'undefined') {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    writable: true,
    value: () => null,
  });
}

// jsdom 31.2 implements pointer capture strictly (only pointerId 1 is an active
// pointer), while tests synthesize pointer events with arbitrary/default ids
// and jsdom does not route captured moves anyway. Keep capture inert, matching
// earlier jsdom versions where it was absent.
if (typeof Element !== 'undefined') {
  const noop = () => {};
  for (const [name, value] of [
    ['setPointerCapture', noop],
    ['releasePointerCapture', noop],
    ['hasPointerCapture', () => false],
  ] as const) {
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      writable: true,
      value,
    });
  }
  if (typeof Element.prototype.scrollTo !== 'function') {
    Object.defineProperty(Element.prototype, 'scrollTo', {
      configurable: true,
      writable: true,
      value(this: Element, first: number | ScrollToOptions, second?: number) {
        if (typeof first === 'object' && first !== null) {
          if (typeof first.left === 'number') this.scrollLeft = first.left;
          if (typeof first.top === 'number') this.scrollTop = first.top;
          return;
        }
        this.scrollLeft = Number(first) || 0;
        this.scrollTop = Number(second) || 0;
      },
    });
  }
}
