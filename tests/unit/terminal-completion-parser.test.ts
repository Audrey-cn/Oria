import { describe, expect, it } from 'vitest';
import { consumeTerminalCompletionData } from '../../src/modules/chat-shell/hooks/useTerminalSessions';

describe('PTY completion marker parser', () => {
  it('does not treat an echoed marker wrapper as command completion', () => {
    const result = consumeTerminalCompletionData(
      `printf '\\n__NEW_CC_TERMINAL_DONE__:marker-1:%s\\n' "$_newcc_exit_code"\r\n`,
      ''
    );

    expect(result.markers).toEqual([]);
    expect(result.displayData).toBe('');
  });

  it('reassembles a completion marker split across arbitrary PTY chunks', () => {
    const first = consumeTerminalCompletionData('\r\n__NEW_CC_TERMINAL_DO', '');
    const second = consumeTerminalCompletionData('NE__:marker-2:17\r\nnext\r\n', first.carry);

    expect(first.markers).toEqual([]);
    expect(second.markers).toEqual([{ markerId: 'marker-2', exitCode: 17 }]);
    expect(second.displayData).toBe('next\r\n');
  });

  it('requires a complete, line-anchored exit code', () => {
    const result = consumeTerminalCompletionData(
      '__NEW_CC_TERMINAL_DONE__:marker-3:$newccExitCode\r\n',
      ''
    );

    expect(result.markers).toEqual([]);
  });
});
