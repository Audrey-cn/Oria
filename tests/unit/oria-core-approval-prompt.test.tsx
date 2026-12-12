import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApprovalPrompt } from '../../src/modules/oria-shell/components/ApprovalPrompt';
import type { OriaCorePendingPrompt } from '../../src/modules/oria-shell/model/types';

function renderPrompt(prompt: OriaCorePendingPrompt, language: string) {
  return renderToStaticMarkup(
    <ApprovalPrompt prompt={prompt} language={language} onRespond={vi.fn()} />
  );
}

const clarifyQuestions: OriaCorePendingPrompt = {
  kind: 'clarify',
  requestId: 'c1',
  sessionId: 's1',
  payload: {
    questions: [
      { question: 'Which environment should this change deploy to — staging or production?' },
    ],
  },
};

describe('ApprovalPrompt body (R11-D08)', () => {
  it('renders questions[].question instead of falling back to the raw kind', () => {
    const html = renderPrompt(clarifyQuestions, 'en');
    expect(html).toContain(
      'Which environment should this change deploy to — staging or production?'
    );
    // The pre-fix defect: the card showed only the literal kind token.
    expect(html).not.toMatch(/>clarify</u);
  });

  it('renders every question in a multi-question payload', () => {
    const html = renderPrompt(
      {
        kind: 'clarify',
        requestId: 'c2',
        sessionId: 's1',
        payload: {
          questions: [{ question: 'First question?' }, { question: 'Second question?' }],
        },
      },
      'en'
    );
    expect(html).toContain('First question?');
    expect(html).toContain('Second question?');
  });

  it('keeps the legacy single-string question path', () => {
    const html = renderPrompt(
      {
        kind: 'clarify',
        requestId: 'c3',
        sessionId: 's1',
        payload: { question: 'Ship it now?' },
      },
      'en'
    );
    expect(html).toContain('Ship it now?');
  });

  it('falls back to prompt/command before the kind token', () => {
    const fromCommand = renderPrompt(
      {
        kind: 'sudo',
        requestId: 'c4',
        sessionId: 's1',
        payload: { command: 'sudo rm /tmp/lock' },
      },
      'en'
    );
    expect(fromCommand).toContain('sudo rm /tmp/lock');
    const bare = renderPrompt(
      { kind: 'secret', requestId: 'c5', sessionId: 's1', payload: {} },
      'en'
    );
    expect(bare).toContain('secret');
  });
});

describe('ApprovalPrompt copy (R11-D03 + R11-D08 titles)', () => {
  it('localizes the submit button (zh=提交, en=Submit)', () => {
    expect(renderPrompt(clarifyQuestions, 'zh')).toContain('提交');
    expect(renderPrompt(clarifyQuestions, 'en')).toContain('Submit');
    expect(renderPrompt(clarifyQuestions, 'en')).not.toContain('提交');
  });

  it('localizes the clarify title as a human sentence, not ALL-CAPS', () => {
    const en = renderPrompt(clarifyQuestions, 'en');
    const zh = renderPrompt(clarifyQuestions, 'zh');
    expect(en).toContain('Clarification needed');
    expect(en).not.toContain('Hermes clarify request');
    expect(en).not.toContain('CLARIFICATION');
    expect(zh).toContain('需要补充信息');
  });

  it('localizes sudo and secret titles', () => {
    const sudo: OriaCorePendingPrompt = {
      kind: 'sudo',
      requestId: 'c6',
      sessionId: 's1',
      payload: { command: 'sudo whoami' },
    };
    const secret: OriaCorePendingPrompt = {
      kind: 'secret',
      requestId: 'c7',
      sessionId: 's1',
      payload: { prompt: 'Enter the API token' },
    };
    expect(renderPrompt(sudo, 'en')).toContain('Administrator password needed');
    expect(renderPrompt(sudo, 'zh')).toContain('需要管理员密码');
    expect(renderPrompt(secret, 'en')).toContain('Secret input needed');
    expect(renderPrompt(secret, 'zh')).toContain('需要输入密钥');
    expect(renderPrompt(secret, 'en')).not.toContain('Hermes secret request');
  });

  it('keeps the data-oria-core-prompt kind hook and password masking for sudo/secret', () => {
    const sudo: OriaCorePendingPrompt = {
      kind: 'sudo',
      requestId: 'c8',
      sessionId: 's1',
      payload: { command: 'sudo whoami' },
    };
    const html = renderPrompt(sudo, 'en');
    expect(html).toContain('data-oria-core-prompt="sudo"');
    expect(html).toContain('type="password"');
    const clarifyHtml = renderPrompt(clarifyQuestions, 'en');
    expect(clarifyHtml).toContain('data-oria-core-prompt="clarify"');
    expect(clarifyHtml).toContain('type="text"');
  });
});
