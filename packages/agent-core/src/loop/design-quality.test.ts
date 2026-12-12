import { describe, it, expect } from 'vitest';
import { detectDesignIssues, isFrontendFile } from './design-quality';
import { createDesignQualityHook } from './design-quality-hook';

describe('detectDesignIssues', () => {
  it('flags img without alt and anchor without href in markup', () => {
    const findings = detectDesignIssues(
      'page.tsx',
      ['<img src="x.png" />', '<a onClick={go}>go</a>'].join('\n')
    );
    const rules = findings.map((f) => f.rule);
    expect(rules).toContain('img-missing-alt');
    expect(rules).toContain('anchor-missing-href');
  });

  it('does not flag a well-formed image', () => {
    const findings = detectDesignIssues('page.tsx', '<img src="x.png" alt="A cat" />');
    expect(findings.find((f) => f.rule === 'img-missing-alt')).toBeUndefined();
  });

  it('flags !important only in style files', () => {
    expect(
      detectDesignIssues('a.css', '.x { color: red !important; }').map((f) => f.rule)
    ).toContain('css-important');
    expect(detectDesignIssues('a.tsx', 'const s = "!important"').map((f) => f.rule)).not.toContain(
      'css-important'
    );
  });

  it('ignores non-frontend files', () => {
    expect(detectDesignIssues('server.ts', '<img>')).toEqual([]);
    expect(isFrontendFile('server.ts')).toBe(false);
    expect(isFrontendFile('App.tsx')).toBe(true);
  });
});

describe('createDesignQualityHook', () => {
  const hook = createDesignQualityHook();

  it('appends feedback after a frontend write with issues', async () => {
    const decision = await hook.onAfterTool?.(
      {
        toolName: 'filesystem.write',
        input: { path: 'ui/Card.tsx', content: '<img src="a.png" />' },
        output: '{"status":"written"}',
      },
      { threadId: 't', turnId: 'r' }
    );
    expect(decision && 'appendToResult' in decision ? decision.appendToResult : '').toContain(
      'design-quality'
    );
  });

  it('stays silent for clean writes and non-frontend / errored writes', async () => {
    const clean = await hook.onAfterTool?.(
      {
        toolName: 'filesystem.write',
        input: { path: 'ui/Card.tsx', content: '<img src="a.png" alt="a" />' },
        output: 'ok',
      },
      { threadId: 't', turnId: 'r' }
    );
    expect(clean).toBeFalsy();

    const backend = await hook.onAfterTool?.(
      {
        toolName: 'filesystem.write',
        input: { path: 'server.ts', content: '<img>' },
        output: 'ok',
      },
      { threadId: 't', turnId: 'r' }
    );
    expect(backend).toBeFalsy();
  });
});
