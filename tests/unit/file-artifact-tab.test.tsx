import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FileArtifactTab } from '../../src/widgets/codex-shell/ui/FileArtifactTab';

describe('file artifact details tab', () => {
  it('shows the generated filename, absolute path, and file actions', () => {
    const html = renderToStaticMarkup(
      <FileArtifactTab language="zh" path="/tmp/newcc-e2e-generated-report.txt" />
    );

    expect(html).toContain('newcc-e2e-generated-report.txt');
    expect(html).toContain('/tmp/newcc-e2e-generated-report.txt');
    expect(html).toContain('打开文件');
    expect(html).toContain('在文件夹中显示');
    expect(html).toContain('复制路径');
    expect(html).toContain('data-file-artifact-details');
  });
});
