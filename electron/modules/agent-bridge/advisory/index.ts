import { app } from 'electron';
import { join } from 'path';
import { getPreloadedShellEnv } from '../../shell-env/service';
import { AdvisoryBindingStore } from './binding-store';
import { AdvisoryCliRunner } from './cli-runner';
import { AdvisoryDogfoodStore } from './dogfood-store';
import { SubAgentDoctor } from './doctor';
import { AdvisoryService } from './service';

let advisoryService: AdvisoryService | null = null;

export function getAdvisoryService(): AdvisoryService {
  if (advisoryService) return advisoryService;
  const userDataPath = app.getPath('userData');
  const bindingStore = new AdvisoryBindingStore(join(userDataPath, 'advisers.json'));
  const doctor = new SubAgentDoctor({
    bindingStore,
    getLoginShellEnv: getPreloadedShellEnv,
  });
  advisoryService = new AdvisoryService({
    bindingStore,
    doctor,
    dogfoodStore: new AdvisoryDogfoodStore(join(userDataPath, 'adviser-dogfood.json')),
    runner: new AdvisoryCliRunner(),
  });
  return advisoryService;
}

export type { AdvisoryReport } from './report';
export type {
  AdviserDogfoodDecision,
  AdviserDogfoodDurationBucket,
  AdviserDogfoodEvent,
  AdviserDogfoodEventInput,
  AdviserDogfoodStatus,
  AdviserDogfoodSummary,
} from './dogfood-metrics';
export type { AdviserDogfoodState } from './dogfood-store';
export { AdvisoryDogfoodStore } from './dogfood-store';
export {
  bucketAdviserDogfoodDuration,
  doesFinalAnswerReferenceAdviserReport,
  normalizeAdviserDogfoodEvent,
  summarizeAdviserDogfood,
} from './dogfood-metrics';
export { renderAdvisoryEvidence } from './report';
export type {
  AdvisoryAgentId,
  AdvisoryManagementResult,
  AdvisoryRunRequest,
  SubAgentDiagnostic,
} from './types';
