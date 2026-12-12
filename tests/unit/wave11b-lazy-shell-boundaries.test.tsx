import { describe, it, expect } from 'vitest';

describe('Wave 11B: OriaCoreChatShell Bundle Slimming', () => {
  describe('Named exports preservation', () => {
    it('should preserve projectOriaCoreWorkbenchSessions export', async () => {
      const module = await import('../../src/modules/oria-shell/components/OriaCoreChatShell');
      expect(module.projectOriaCoreWorkbenchSessions).toBeDefined();
      expect(typeof module.projectOriaCoreWorkbenchSessions).toBe('function');
    });

    it('should preserve oriaCoreProjectSessionWorkspace export', async () => {
      const module = await import('../../src/modules/oria-shell/components/OriaCoreChatShell');
      expect(module.oriaCoreProjectSessionWorkspace).toBeDefined();
      expect(typeof module.oriaCoreProjectSessionWorkspace).toBe('function');
    });

    it('should preserve projectOriaCoreCronSidebarAutomation export', async () => {
      const module = await import('../../src/modules/oria-shell/components/OriaCoreChatShell');
      expect(module.projectOriaCoreCronSidebarAutomation).toBeDefined();
      expect(typeof module.projectOriaCoreCronSidebarAutomation).toBe('function');
    });

    it('should preserve OriaCoreChatShell component export', async () => {
      const module = await import('../../src/modules/oria-shell/components/OriaCoreChatShell');
      expect(module.OriaCoreChatShell).toBeDefined();
      expect(typeof module.OriaCoreChatShell).toBe('function');
    });
  });

  describe('Lazy-loaded heavy components', () => {
    it('should lazy-load OriaCoreDesktopWorkspace in renderOriaCoreShellFrame', async () => {
      // Read the source file to verify lazy() usage
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      // Verify OriaCoreDesktopWorkspace is lazy-loaded
      expect(content).toMatch(/const OriaCoreDesktopWorkspace = lazy\(/);
      expect(content).toMatch(/import\(['"]\.\/OriaCoreDesktopWorkspace['"]\)/);

      // Verify it's not statically imported
      expect(content).not.toMatch(
        /^import \{ OriaCoreDesktopWorkspace \} from ['"]\.\/OriaCoreDesktopWorkspace['"]/m
      );
    });

    it('should lazy-load ProfileHandoffDialog in renderOriaCoreShellFrame', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toMatch(/const ProfileHandoffDialog = lazy\(/);
      expect(content).toMatch(/import\(['"]\.\/ProfileHandoffDialog['"]\)/);
      expect(content).not.toMatch(
        /^import \{ ProfileHandoffDialog \} from ['"]\.\/ProfileHandoffDialog['"]/m
      );
    });

    it('should lazy-load ChatSearchPalette in renderOriaCoreShellFrame', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toMatch(/const ChatSearchPalette = lazy\(/);
      expect(content).toMatch(/import\(['"].*codex-shell['"]\)/);
      expect(content).not.toMatch(/^import.*ChatSearchPalette.*from ['"].*codex-shell['"]/m);
    });

    it('should lazy-load CodexRunLogModal in renderOriaCoreShellFrame', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toMatch(/const CodexRunLogModal = lazy\(/);
      expect(content).toMatch(/import\(['"].*codex-shell['"]\)/);
      expect(content).not.toMatch(/^import.*CodexRunLogModal.*from ['"].*codex-shell['"]/m);
    });

    it('should lazy-load ForkDialog in renderOriaCoreShellFrame', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toMatch(/const ForkDialog = lazy\(/);
      expect(content).toMatch(/import\(['"].*ForkDialog['"]\)/);
      expect(content).not.toMatch(/^import \{ ForkDialog \} from/m);
    });

    it('lazy-loads the history overlay after opening it from the sidebar', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/hooks/useOriaCoreThreadHeader.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toMatch(/const HistoryBrowser = lazy\(/);
      expect(content).toMatch(/import\(['"]\.\.\/components\/HistoryBrowser['"]\)/);
      expect(content).not.toMatch(/^import \{ HistoryBrowser \} from/m);
    });

    it('keeps history and the RPE banner out of the conversation canvas', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).not.toMatch(/RpeWorkflowEntry|HistoryBrowser/);
    });

    it('should lazy-load FullAccessWarning in renderOriaCoreConversationSurface', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toMatch(/const FullAccessWarning = lazy\(/);
      expect(content).toMatch(/import\(['"]\.\/FullAccessWarning['"]\)/);
      expect(content).not.toMatch(
        /^import \{ FullAccessWarning \} from ['"]\.\/FullAccessWarning['"]/m
      );
    });

    it('should lazy-load settings sections in renderOriaCoreSettingsOverlay', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreSettingsOverlay.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      // Verify all heavy settings sections are lazy-loaded
      expect(content).toMatch(/const ArtifactsSettingsSection = lazy\(/);
      expect(content).toMatch(/const OpsSettingsSection = lazy\(/);
      expect(content).toMatch(/const SettingsCapabilitySection = lazy\(/);

      // Verify they're not statically imported
      expect(content).not.toMatch(/^import \{ ArtifactsSettingsSection \} from/m);
      expect(content).not.toMatch(/^import \{ OpsSettingsSection \} from/m);
      expect(content).not.toMatch(/^import \{ SettingsCapabilitySection \} from/m);
    });
  });

  describe('Suspense boundaries', () => {
    it('should wrap lazy components in Suspense in renderOriaCoreShellFrame', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      // Verify Suspense is imported
      expect(content).toContain('Suspense');
      expect(content).toContain("from 'react'");

      // Verify Suspense wraps are present (look for the pattern)
      expect(content).toContain('<Suspense fallback={null}>');
    });

    it('should wrap lazy components in Suspense in renderOriaCoreConversationSurface', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toContain('Suspense');
      expect(content).toContain("from 'react'");
      expect(content).toContain('<Suspense fallback={null}>');
    });

    it('wraps the settings overlay at the shell boundary', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreSettingsOverlay.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toContain('use(getSettingsNavigation())');
      expect(content).toContain("from 'react'");
      const shell = await fs.readFile(
        path.join(path.dirname(filePath), 'OriaCoreChatShell.tsx'),
        'utf-8'
      );
      expect(shell).toMatch(/<Suspense fallback=\{null\}>\s*\{settingsOverlay\}\s*<\/Suspense>/);
    });
  });

  describe('Core visible components NOT lazy-loaded', () => {
    it('should NOT lazy-load InputArea', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      // InputArea should be statically imported
      expect(content).toContain('InputArea');
      expect(content).toContain('composer');
      expect(content).not.toContain('const InputArea = lazy(');
    });

    it('should NOT lazy-load ModelSelector', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toContain('ModelSelector');
      expect(content).not.toContain('const ModelSelector = lazy(');
    });

    it('should NOT lazy-load ChatShellHeaderLayer', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/OriaCoreChatShell.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toContain('ChatShellHeaderLayer');
      expect(content).toContain('chat-shell');
      expect(content).not.toContain('const ChatShellHeaderLayer = lazy(');
    });

    it('should NOT lazy-load CodexSidebar (ChatShellSidebarPane)', async () => {
      const fs = await import('fs/promises');
      const path = await import('path');
      const filePath = path.resolve(
        __dirname,
        '../../src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'
      );
      const content = await fs.readFile(filePath, 'utf-8');

      expect(content).toContain('ChatShellSidebarPane');
      expect(content).toContain('chat-shell');
      expect(content).not.toContain('const ChatShellSidebarPane = lazy(');
    });
  });
});
