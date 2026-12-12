export type GuiPlanArtifact = {
  id: string;
  threadId: string;
  workspaceRoot: string;
  relativePath: string;
  sourceRequest?: string;
  title?: string;
  absolutePath?: string;
};

export type GuiPlanSaveStatus = 'unsaved' | 'saving' | 'saved' | 'error';
export type GuiPlanPreviewMode = 'live' | 'source' | 'split';
export type GuiPlanOperationStatus = 'idle' | 'drafting' | 'refining' | 'error';

export const GUI_PLAN_RELATIVE_DIR = '.kunsdd/plan';
export const GUI_PLAN_CREATE_PLAN_TOOL_NAME = 'create_plan';

export function isGuiPlanRelativePath(path: string): boolean {
  return path.startsWith(GUI_PLAN_RELATIVE_DIR + '/');
}

export function buildPlanRelativePath(parent: string, name: string): string {
  return `${parent}/${name}`.replace(/\/+/g, '/');
}

export async function nextAvailablePlanRelativePath(
  _workspaceRoot: string,
  _parentDir: string,
  baseName: string
): Promise<string> {
  return `${GUI_PLAN_RELATIVE_DIR}/${
    baseName
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'plan'
  }.md`;
}

export function planDisplayNameFromRelativePath(relativePath: string): string {
  return relativePath.split('/').pop()?.replace(/\.md$/, '') ?? relativePath;
}

export function planFeatureNameFromRequest(request: string): string {
  const words = request.split(/\s+/).slice(0, 5);
  return (
    words
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .slice(0, 60) || 'feature'
  );
}
