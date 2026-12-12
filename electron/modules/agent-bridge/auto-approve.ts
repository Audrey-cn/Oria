export interface AutoApproveConfig {
  tools: string[];
  riskLevels: ('safe' | 'cautious')[];
  alwaysAllowPatterns: string[];
}

export function shouldAutoApprove(
  toolName: string,
  riskLevel: 'safe' | 'cautious' | 'dangerous',
  config: AutoApproveConfig
): boolean {
  if (riskLevel === 'safe') return true;

  if (riskLevel === 'dangerous') return false;

  if (config.tools.includes(toolName)) return true;

  if (
    config.alwaysAllowPatterns.some((pattern) => {
      try {
        return new RegExp(pattern).test(toolName);
        // Invalid always-allow regex falls back to exact-name matching.
      } catch {
        return pattern === toolName;
      }
    })
  ) {
    return true;
  }

  return false;
}

export const DEFAULT_AUTO_APPROVE_CONFIG: AutoApproveConfig = {
  tools: [],
  riskLevels: ['safe'],
  alwaysAllowPatterns: [],
};
