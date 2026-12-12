import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
} from '../../../entities/session';
import type { SidebarAgentScope } from '../../../widgets/codex-shell';

export function projectOriaCoreAgentWorkspace(
  sessions: readonly ChatSession[],
  projects: readonly ProjectItem[],
  scope: SidebarAgentScope,
  workflows: readonly ConversationProfileHandoffWorkflow[] = []
) {
  if (scope.kind === 'all') {
    return { sessions: [...sessions], projects: [...projects], workflows: [...workflows] };
  }
  const owns = (profile: string | null | undefined) => (profile ?? null) === scope.profile;
  return {
    sessions: sessions.filter((session) => owns(session.oriaCoreProfile)),
    projects: projects.filter((project) => owns(project.profile)),
    workflows: workflows.flatMap((workflow) => {
      const segments = workflow.segments.filter((segment) => owns(segment.durable.profile));
      return segments.length > 0 ? [{ ...workflow, segments }] : [];
    }),
  };
}
