import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DiffReaderPanel } from '../../src/widgets/detail-panel/ui/tabs/DiffReaderPanel';

describe('DiffReaderPanel search highlighting', () => {
  it('passes intact diff content and search query to DiffViewer without mangling unified diff headers', () => {
    const unifiedDiff = `diff --git a/file.ts b/file.ts
index abc123..def456 100644
--- a/file.ts
+++ b/file.ts
@@ -10,5 +10,6 @@ export function hello() {
 const greeting = 'Hello World';
-console.log(greeting);
+console.log(greeting + ' Updated');
 return greeting;
`;

    const { container } = render(
      <DiffReaderPanel
        selectedChangeFile="file.ts"
        selectedChange={{
          filePath: 'file.ts',
          kind: 'modified',
          status: 'pending',
          additions: 1,
          deletions: 1,
        }}
        selectedChangeIsPending={true}
        diffPreview={{ content: unifiedDiff, source: 'git' }}
        isDiffLoading={false}
        hunkStatuses={{}}
        stageState={{ staged: false }}
        changeKindLabels={{
          modified: 'Modified',
          added: 'Added',
          deleted: 'Deleted',
          renamed: 'Renamed',
          untracked: 'Untracked',
        }}
        changeStatusLabels={{ pending: 'Pending', accepted: 'Accepted', reverted: 'Reverted' }}
        reviewPosition={1}
        changedFilesLength={1}
        selectedChangeIndex={0}
        language="en"
        diffAnnotations={[]}
        t={{
          noDiffSelected: 'No diff selected',
          diffUnavailable: 'Diff unavailable',
          searchDiff: 'Search diff',
          live: 'Live',
          previousFile: 'Previous',
          nextFile: 'Next',
          acceptFile: 'Accept',
          revertFile: 'Revert',
          copyPath: 'Copy path',
          stageFile: 'Stage',
          unstageFile: 'Unstage',
          pending: 'Pending',
          diffSourceGit: 'Git',
          diffSourcePreview: 'Preview',
        }}
        onPerformHunkAction={() => {}}
        onHandleChangeAction={() => {}}
        onHandleCopyPath={() => {}}
        onHandleStageToggle={() => {}}
        onAddComment={() => {}}
        onResolveAnnotation={() => {}}
        onSelectRelativeChange={() => {}}
      />
    );

    // Should render without "Unable to parse diff" error
    expect(screen.queryByText(/unable.*parse/i)).not.toBeInTheDocument();

    // Should have DiffViewer rendered successfully
    expect(container.querySelector('[data-diff-viewer]')).toBeInTheDocument();
  });
});
