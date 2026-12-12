import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MemoryStore } from '@electron/modules/memory/store';

let dir: string;
let file: string;
let tick: number;
const clock = () => tick;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-store-'));
  file = path.join(dir, 'sub', 'memories.json');
  tick = 1000;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('MemoryStore', () => {
  it('records candidates, creating the file and persisting', () => {
    const store = new MemoryStore(file, clock);
    const inserted = store.record(
      [{ kind: 'preference', text: 'use pnpm instead of npm', salience: 0.8 }],
      'global'
    );
    expect(inserted).toHaveLength(1);
    expect(inserted[0].id).toBeTruthy();
    expect(fs.existsSync(file)).toBe(true);

    // a fresh store reads back the persisted item
    const reopened = new MemoryStore(file, clock);
    expect(reopened.all()).toHaveLength(1);
    expect(reopened.all()[0].text).toBe('use pnpm instead of npm');
  });

  it('drops low-salience candidates (v1 judge threshold)', () => {
    const store = new MemoryStore(file, clock);
    expect(
      store.record([{ kind: 'fact', text: 'minor thing', salience: 0.4 }], 'global')
    ).toHaveLength(0);
    expect(store.all()).toHaveLength(0);
  });

  it('reinforces a near-duplicate instead of inserting a second copy', () => {
    const store = new MemoryStore(file, clock);
    store.record(
      [{ kind: 'preference', text: 'always use tabs not spaces', salience: 0.7 }],
      'global'
    );
    tick = 2000;
    const inserted = store.record(
      [{ kind: 'preference', text: 'use tabs not spaces always', salience: 0.85 }],
      'global'
    );
    expect(inserted).toHaveLength(0);
    expect(store.all()).toHaveLength(1);
    expect(store.all()[0].updatedAt).toBe(2000);
    expect(store.all()[0].salience).toBeGreaterThan(0.85);
  });

  it('scopes project memories and includes global in forContext', () => {
    const store = new MemoryStore(file, clock);
    store.record([{ kind: 'preference', text: 'reply in Chinese', salience: 0.8 }], 'global');
    store.record(
      [{ kind: 'convention', text: 'this repo uses vitest', salience: 0.8 }],
      'project',
      '/proj/a'
    );
    store.record(
      [{ kind: 'convention', text: 'that repo uses jest', salience: 0.8 }],
      'project',
      '/proj/b'
    );

    const forA = store.forContext('/proj/a');
    expect(forA.map((m) => m.text).sort()).toEqual(['reply in Chinese', 'this repo uses vitest']);
    expect(store.forContext().map((m) => m.text)).toEqual(['reply in Chinese']); // global only
  });

  it('removes an item', () => {
    const store = new MemoryStore(file, clock);
    const [item] = store.record(
      [{ kind: 'preference', text: 'use pnpm always', salience: 0.8 }],
      'global'
    );
    expect(store.remove(item.id)).toBe(true);
    expect(store.all()).toHaveLength(0);
    expect(store.remove('nope')).toBe(false);
  });

  it('survives a corrupt file by starting empty', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not json');
    const store = new MemoryStore(file, clock);
    expect(store.all()).toEqual([]);
  });
});
