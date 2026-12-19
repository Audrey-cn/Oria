import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { naturalIntent } from '../../electron/shared/rpe-natural-intent';
import { proposalScope } from '../../electron/modules/rpe-workflow/proposal-scope';

it.each([
  '[RPE] preview input.json',
  '[rpe] incomplete',
  '[RPE] pretty a.json A.json',
  '[RPE] pretty a.json b.json\nother text',
  '[RPE] pretty a.json dir/b.json',
])('limits ambiguous or preview turns to capabilities: %s', (text) =>
  expect(proposalScope(text)).toBe('preview')
);
it.each(['[RPE] pretty input.json result.json', '[RPE] minify 输入.json 副本.json'])(
  'commits the original command %s',
  (text) => expect(proposalScope(text)).toEqual(createHash('sha256').update(text).digest('hex'))
);
it('does not activate from embedded material', () => {
  expect(proposalScope('Read this note: [RPE] pretty a.json b.json')).toBeNull();
});

it.each([
  '帮我看看 order.json，先别改',
  '只预览 order.json',
  'preview order.json',
  '请查看 order.json，不要修改文件',
])('reads only named file for %s', (text) => {
  expect(naturalIntent(text)).toEqual({ kind: 'read', source: 'order.json' });
  expect(proposalScope(text)).toBe(
    'read-' + createHash('sha256').update('order.json').digest('hex')
  );
});
it.each([
  ['请把 order.json 格式化另存为 pretty.json', 'pretty'],
  ['把 order.json 压缩另存为 pretty.json', 'minify'],
  ['format order.json as pretty.json', 'pretty'],
])('pins exact user turn %s', (text, style) => {
  expect(proposalScope(text)).toBe(
    'copy-' +
      createHash('sha256')
        .update(JSON.stringify([text, 'order.json', 'pretty.json', style]))
        .digest('hex')
  );
});
it.each([
  '把 order.json 格式化另存为 order.json',
  '帮我看看这份文件，先别改',
  'preview ../order.json',
  'format order.json as sub/pretty.json',
  '看看 order.json，再覆盖它',
  '只读 order.json，另存为 output.json',
  '请把 ../a.json 格式化另存为 b.json',
])('clarifies %s', (text) => expect(naturalIntent(text)?.kind).toBe('clarify'));

it('preserves the existing ask-first style lookup', () => {
  expect(naturalIntent('Format file.json as before, ask me first if missing.')).toBeNull();
});

it.each([
  '请不要把order.json压缩成copy.json',
  '不要把order.json格式化另存为copy.json',
  '先别将order.json压缩另存为copy.json',
  '请只读查看 ../order.json',
  '不要将order.json压缩另存成copy.json',
  '只读查看 a.json 和 b.json',
  'Please show me ../data.json',
  'read a.json and save b.json',
  'Please minify notes.json and save as NOTES.json',
  'Summarize one.json, then preview two.json',
])('retains ambiguous or negative wording for clarification: %s', (text) => {
  expect(naturalIntent(text)).toEqual({ kind: 'clarify' });
});

it.each([
  '请帮我查看一下 订单-9.json，先别改！',
  'Please show me 订单-9.json!',
  '请只读查看 订单-9.json。',
  'Summarize 订单-9.json, read only.',
])('preserves exact preview basename for %s', (text) => {
  expect(naturalIntent(text)).toEqual({ kind: 'read', source: '订单-9.json' });
});

it.each([
  'Can you preview order.json?',
  'Could you summarize order.json?',
  '能帮我看看 order.json 吗？',
  'Please minify order.json',
  '帮我把 order.json 格式化一下',
  '帮我看一下这个文件',
  '把 order.json 格式化一下，保存为 ../bad.json',
  'Can you preview ../order.json?',
  '请问可以查看 order.json 吗？',
])('does not route an uncertain file request to ordinary chat: %s', (text) => {
  expect(naturalIntent(text)?.kind).toBe('clarify');
  expect(proposalScope(text)).toBe('preview');
});
it('recognizes short requests without broadening negative or quoted messages', () => {
  expect(naturalIntent('帮我看下 stock.json')).toEqual({ kind: 'read', source: 'stock.json' });
  expect(naturalIntent('把 stock.json 压缩一下，保存为 clean.json')).toEqual({
    kind: 'copy',
    source: 'stock.json',
    target: 'clean.json',
    style: 'minify',
  });
  expect(naturalIntent('不要帮我看下 stock.json')?.kind).toBe('clarify');
  expect(naturalIntent('Explain how to preview order.json')).toBeNull();
});
