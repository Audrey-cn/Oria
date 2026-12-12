import { describe, expect, it } from 'vitest';
import { sessionDeleteErrorMessage } from '../../src/modules/oria-shell/model/sessionDeleteError';

describe('session deletion error feedback', () => {
  it.each([
    ['cannot delete an active session in the logical conversation', '请先停止任务'],
    ['cannot delete an active queued session', '清空消息队列'],
    ['Oria Core session secret-id is attached to another renderer', '其他窗口'],
    ['Renderer 7 does not own Hermes session secret-id', '其他窗口'],
    [
      'delete failed: Refused to delete a session that has gateway runtime history: state.db was upgraded by a newer Hermes, and this older Hermes cannot delete such sessions. Downgrading is unsupported.',
      '请升级 Oria',
    ],
    ['delete failed: Downgrading is unsupported', '恢复升级前的备份'],
    ['delete failed: database is locked', '数据库正忙'],
    ['delete failed: attempt to write a readonly database', '文件权限'],
    ['delete failed: Refusing to read /private/state.db: sensitive details', '删除对话失败'],
    ['delete failed: FOREIGN KEY constraint failed', '删除对话失败'],
  ])('translates %s without leaking the IPC error', (raw, expected) => {
    const message = sessionDeleteErrorMessage(
      new Error(
        `Error invoking remote method 'oria-engine:delete-session': OriaCoreJsonRpcError: ${raw}`
      ),
      'zh'
    );
    expect(message).toContain(expected);
    expect(message).not.toMatch(/hermes-runtime|Refus|secret-id|private|FOREIGN KEY/);
  });
});

it('explains newer-Hermes deletion failures in English without exposing the raw error', () => {
  const message = sessionDeleteErrorMessage(
    new Error('private path: state.db was upgraded by a newer Hermes'),
    'en'
  );
  expect(message).toContain('Update Oria or restore a backup from before the upgrade');
  expect(message).not.toMatch(/private|[\u3400-\u9fff]/);
});
