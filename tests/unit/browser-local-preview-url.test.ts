import { describe, expect, it } from 'vitest';
import { isLocalPreviewUrl } from '../../src/shared/lib/browserUrls';

describe('local preview URL classification', () => {
  it.each([
    'http://localhost:3000/a',
    'https://LOCALHOST/',
    'http://127.0.0.1:8000',
    'http://[::1]:3000',
    'http://0.0.0.0:5173',
    'https://app.local/page',
    'http://a.b.local',
    'file:///tmp/index.html',
  ])('allows the local target %s', (url) => expect(isLocalPreviewUrl(url)).toBe(true));
  it.each([
    '',
    'localhost:3000',
    'not a url',
    'https://python.org',
    'https://github.com',
    'https://localhost.example.com',
    'https://app.local.evil.test',
    'https://localhost@python.org',
    'http://192.168.1.5',
    'http://127.0.0.2',
    'javascript://localhost/alert(1)',
    'ftp://localhost/file',
    'https://local',
  ])('rejects the non-preview target %s', (url) => expect(isLocalPreviewUrl(url)).toBe(false));
});
