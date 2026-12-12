import { useEffect, useState } from 'react';
import { configureAgent } from '../../desktop-bridge';

export type AgentConfigurationStatus = 'configured' | 'preview' | 'error';

interface UseAgentConfigurationOptions {
  isElectron: boolean;
  modelProvider: string;
  modelName: string;
  temperature: number;
  maxTokens: number;
}

interface AgentConfigurationState {
  status: AgentConfigurationStatus;
  reason: string;
}

export function useAgentConfiguration({
  isElectron,
  modelProvider,
  modelName,
  temperature,
  maxTokens,
}: UseAgentConfigurationOptions): AgentConfigurationState {
  const [state, setState] = useState<AgentConfigurationState>({
    status: isElectron ? 'error' : 'preview',
    reason: '',
  });

  useEffect(() => {
    let disposed = false;

    const handleSettingsChange = async () => {
      try {
        const result = await configureAgent({
          providerId: modelProvider,
          modelId: modelName,
          temperature,
          maxTokens,
        });

        if (!disposed) {
          setState({
            status: result.configured ? 'configured' : isElectron ? 'error' : 'preview',
            reason: result.reason ?? '',
          });
        }
      } catch {
        if (!disposed) {
          setState({
            status: 'error',
            reason: 'Agent configuration failed.',
          });
        }
      }
    };

    void handleSettingsChange();

    return () => {
      disposed = true;
    };
  }, [isElectron, maxTokens, modelName, modelProvider, temperature]);

  return state;
}
