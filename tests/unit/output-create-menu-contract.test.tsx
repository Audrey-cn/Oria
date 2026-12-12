import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';
import {
  ARTIFACT_CREATE_KINDS,
  ARTIFACT_CREATE_PRESET_PROMPTS,
  progressPopoverCopy,
} from '../../src/widgets/codex-shell/ui/ProgressSteps';
import { ProgressPopoverSectionView } from '../../src/widgets/codex-shell/ui/ProgressPopoverSectionView';

/**
 * 环境信息窗 B 批（输出区创建菜单 + SectionCount）契约锚定（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-25-env-summary-tier1.md
 *   §2.1 B 批 i18n 键表（zh 逐字）  §3.2 菜单结构/onCreateArtifact 链/竞态守卫
 *   §5 验收测试（本文件）
 * 复核对账：§0 —— 本批菜单 5 串 zh 文案 R1 逐字复用（bundle zh-CN-BQr_ouOR.js）；
 * 菜单结构 R3 镜像重写（Codex 组件仅 minified）；预设提示词为本仓库特有（Codex 在 Rust 侧）。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('B 批 · 菜单文案 R1 逐字锚定（契约 §2.1）', () => {
  it('zh menu strings match the bundle values verbatim', () => {
    expect(progressPopoverCopy.zh.artifacts.create).toBe('创建文件或站点');
    expect(progressPopoverCopy.zh.artifacts.document).toBe('创建文档');
    expect(progressPopoverCopy.zh.artifacts.presentation).toBe('创建演示文稿');
    expect(progressPopoverCopy.zh.artifacts.spreadsheet).toBe('创建电子表格');
    expect(progressPopoverCopy.zh.artifacts.site).toBe('创建网站');
  });

  it('the zh copy literals are anchored in ProgressSteps source (grep-able provenance)', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    for (const literal of [
      "create: '创建文件或站点'",
      "document: '创建文档'",
      "presentation: '创建演示文稿'",
      "spreadsheet: '创建电子表格'",
      "site: '创建网站'",
    ]) {
      expect(steps).toContain(literal);
    }
  });

  it('the en mirror strings exist for the non-zh render path', () => {
    expect(progressPopoverCopy.en.artifacts.create).toBe('Create file or site');
    expect(progressPopoverCopy.en.artifacts.document).toBe('Create document');
    expect(progressPopoverCopy.en.artifacts.presentation).toBe('Create presentation');
    expect(progressPopoverCopy.en.artifacts.spreadsheet).toBe('Create spreadsheet');
    expect(progressPopoverCopy.en.artifacts.site).toBe('Create website');
  });
});

describe('B 批 · 预设提示词表（特有；契约 §3.2）', () => {
  it('anchors the 4 zh presets by 请创建 prefix + category word', () => {
    expect(ARTIFACT_CREATE_KINDS).toEqual(['document', 'presentation', 'spreadsheet', 'site']);
    expect(ARTIFACT_CREATE_PRESET_PROMPTS.document.zh).toMatch(/^请创建.+文档/);
    expect(ARTIFACT_CREATE_PRESET_PROMPTS.presentation.zh).toMatch(/^请创建.+演示文稿/);
    expect(ARTIFACT_CREATE_PRESET_PROMPTS.spreadsheet.zh).toMatch(/^请创建.+电子表格/);
    expect(ARTIFACT_CREATE_PRESET_PROMPTS.site.zh).toMatch(/^请创建.+网站/);
  });

  it('every kind carries both a zh and an en preset', () => {
    for (const kind of ARTIFACT_CREATE_KINDS) {
      const preset = ARTIFACT_CREATE_PRESET_PROMPTS[kind];
      expect(preset.zh).toBeTruthy();
      expect(preset.en).toBeTruthy();
    }
  });
});

describe('B 批 · header actions 槽（非嵌套；契约 §3.2）', () => {
  it('the collapsible header is refactored to a flex row: toggle button closes before the menu slot', () => {
    const view = readSource('src/widgets/codex-shell/ui/ProgressPopoverSectionView.tsx');
    const collapsibleBlock = view.slice(
      view.indexOf('{collapsible ? ('),
      view.indexOf(") : section.id === 'context' ? (")
    );
    expect(collapsibleBlock).toContain(
      '<div className="flex h-7 min-h-7 w-full items-center gap-1.5 pb-0.5 pe-2.5'
    );
    expect(collapsibleBlock).toContain('onClick={onToggle}');
    // The menu must sit OUTSIDE the toggle <button> (nested buttons are invalid HTML)
    expect(collapsibleBlock).toContain('</button>');
    expect(collapsibleBlock).toContain('{section.createArtifactMenu && onCreateArtifact ? (');
    expect(collapsibleBlock).toContain('<ArtifactCreateMenu');
  });

  it('the section schema carries the createArtifactMenu marker from the output push', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    expect(steps).toContain('createArtifactMenu?: boolean;');
    const outputPush = steps.slice(steps.indexOf("id: 'output'"));
    expect(outputPush).toContain('createArtifactMenu: true,');
  });

  it('renders the menu only for marked sections, with the R1 aria label and the disabled guard', () => {
    const section = {
      id: 'output' as const,
      title: progressPopoverCopy.zh.output,
      rows: [{ id: 'out:1', title: 'build.md', icon: 'file' as const, tone: 'muted' as const }],
      summary: '1',
      createArtifactMenu: true,
    };
    const base = {
      actionLabelFor: () => '',
      handlerForAction: () => undefined,
      language: 'zh' as const,
      collapsible: true,
      isOpen: true,
      onToggle: () => undefined,
    };
    const enabled = renderToStaticMarkup(
      <ProgressPopoverSectionView
        {...base}
        section={section}
        onCreateArtifact={() => undefined}
        createArtifactDisabled={false}
      />
    );
    expect(enabled).toContain('data-artifact-create-menu');
    expect(enabled).toContain('aria-label="创建文件或站点"');
    expect(enabled).toContain('data-status-inspector-action="artifact-create"');
    expect(enabled).toContain('>1</span>');

    const disabled = renderToStaticMarkup(
      <ProgressPopoverSectionView
        {...base}
        section={section}
        onCreateArtifact={() => undefined}
        createArtifactDisabled
      />
    );
    expect(disabled).toContain('disabled');

    const unmarked = renderToStaticMarkup(
      <ProgressPopoverSectionView
        {...base}
        section={{ ...section, createArtifactMenu: undefined }}
      />
    );
    expect(unmarked).not.toContain('data-artifact-create-menu');
  });
});

describe('B 批 · onCreateArtifact 链（契约 §3.2）', () => {
  it('ProgressInspectorContent threads the prop and derives the race guard from the status digest', () => {
    const content = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    expect(content).toContain('onCreateArtifact?: (kind: ArtifactCreateKind) => void;');
    expect(content).toContain(
      "const createArtifactDisabled = statusDigest.tone === 'running' || Boolean(activeToolCall);"
    );
    expect(content).toContain('createArtifactDisabled={createArtifactDisabled}');
    const menuWiring = content.slice(
      content.indexOf('onCreateArtifact={'),
      content.indexOf('createArtifactDisabled={')
    );
    expect(menuWiring).toContain('onCreateArtifact(kind);');
    expect(menuWiring).toContain('onActionClose?.();');
    expect(content).toContain('import { ProgressPopoverSectionView');
  });

  it('both floating surfaces pass onCreateArtifact through to the inspector', () => {
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain('onCreateArtifact?: (kind: ArtifactCreateKind) => void;');
    expect(popover).toContain('onCreateArtifact={onCreateArtifact}');

    const dock = readSource('src/widgets/codex-shell/ui/CodexProgressDock.tsx');
    expect(dock).toContain('onCreateArtifact?: (kind: ArtifactCreateKind) => void;');
    expect(dock).toContain('onCreateArtifact={onCreateArtifact}');
  });

  it('Workbench retires radar creation wiring while keeping the shared composer submission path', () => {
    const shell = readSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
    const frame = readSource('src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx');
    const submit = readSource('src/modules/oria-shell/hooks/useOriaCoreComposerSubmit.ts');
    expect(shell).toContain('useOriaCoreComposerSubmit({');
    expect(shell).not.toContain('const createArtifact =');
    expect(frame).not.toContain('onCreateArtifact={createArtifact}');
    expect(frame).not.toContain('<CodexProgressDock');
    // send() delegates to the shared submission helper (single chain, no duplication)
    expect(submit).toContain(
      'return submitRawValue(rawValue, { attachmentPaths, clearComposer: true });'
    );
    expect(submit).toContain('const submitRawValue = async (');
  });
});
