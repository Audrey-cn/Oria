import { describe, expect, it } from 'vitest';
import { isDeliverableArtifactPath, toolArtifactPaths } from '../../src/shared/lib/localArtifacts';

describe('deliverable artifact filtering', () => {
  it.each([
    'SKILL.md',
    '/workspace/skill.MD',
    'SOUL.md',
    '/workspace/Memory.md',
    'AGENTS.md',
    'CLAUDE.md',
    'TOOLS.md',
    'HEARTBEAT.md',
    '/workspace/skills/report.md',
    'skills/report.md',
    '/workspace/runtime/chart.html',
    '/workspace/bootstrap-cache/report.pdf',
    'C:\\workspace\\SKILLS\\guide.md',
    'C:\\workspace\\node_modules\\chart.html',
  ])('never promotes the internal file %s, even from a write receipt', (path) => {
    expect(isDeliverableArtifactPath(path)).toBe(false);
    expect(
      toolArtifactPaths({
        name: 'write_file',
        args: { path },
        result: { output_path: path },
      })
    ).toEqual([]);
    expect(toolArtifactPaths({ name: 'write_file', output: `Wrote ${path}` })).toEqual([]);
    expect(toolArtifactPaths({ writtenPaths: [path] })).toEqual([]);
  });

  it.each([
    'skill_view',
    'read_file',
    'inspect_file',
    'search_files',
    'tool_search',
    'tool_describe',
    'web_extract',
    'web_search',
    'terminal',
    'execute_code',
    'preview_file',
    'rewrite_file',
    'read_generated_file',
  ])('ignores all path evidence from %s tools', (name) => {
    for (const field of ['name', 'toolName']) {
      expect(
        toolArtifactPaths({
          [field]: name,
          args: { path: '/workspace/report.md' },
          output_path: '/workspace/chart.html',
          result: {
            writtenPaths: ['/workspace/report.md', '/workspace/SKILL.md', '/workspace/SOUL.md'],
            content: 'Created /workspace/report.md',
            tool_results: [{ name: 'write_file', output: 'Wrote /workspace/chart.html' }],
          },
        })
      ).toEqual([]);
    }
  });

  it.each([
    'write_file',
    'create_file',
    'save_file',
    'export_pdf',
    'render_chart',
    'generate_report',
  ])('retains explicit deliverables from %s', (toolName) => {
    expect(isDeliverableArtifactPath('/workspace/report.md')).toBe(true);
    expect(isDeliverableArtifactPath('/workspace/chart.html')).toBe(true);
    expect(toolArtifactPaths({ toolName, args: { path: '/workspace/report.md' } })).toEqual([
      '/workspace/report.md',
    ]);
    expect(
      toolArtifactPaths({ name: toolName, result: { output_path: '/workspace/chart.html' } })
    ).toEqual(['/workspace/chart.html']);
  });

  it('retains successful write receipts without harvesting file contents or nested read results', () => {
    expect(
      toolArtifactPaths({
        name: 'write_file',
        args: { path: '/workspace/report.md', content: 'Created /workspace/old.pdf' },
        result: 'Wrote /workspace/report.md',
        tool_results: [{ name: 'read_file', result: { path: '/workspace/old.pdf' } }],
      })
    ).toEqual(['/workspace/report.md', '/workspace/report.md']);
    expect(
      toolArtifactPaths({ name: 'write_file', is_error: true, args: { path: 'report.md' } })
    ).toEqual([]);
    expect(toolArtifactPaths({ result: { writtenPaths: ['report.md', 'chart.html'] } })).toEqual([
      'report.md',
      'chart.html',
    ]);
    expect(isDeliverableArtifactPath('/workspace/skills-report.md')).toBe(true);
  });
});
