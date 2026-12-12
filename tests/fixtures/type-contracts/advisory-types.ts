import type {
  AdvisoryAgentId as SharedAdvisoryAgentId,
  AdvisoryManagementResult as SharedAdvisoryManagementResult,
  SubAgentDiagnostic as SharedSubAgentDiagnostic,
} from '../../../src/shared/types/advisory';
import type {
  AdvisoryAgentId as BridgeAdvisoryAgentId,
  AdvisoryManagementResult as BridgeAdvisoryManagementResult,
  SubAgentDiagnostic as BridgeSubAgentDiagnostic,
} from '../../../src/modules/desktop-bridge/types';

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? true
    : false;
type Assert<Condition extends true> = Condition;

export type AdvisoryAgentIdContract = Assert<Equal<BridgeAdvisoryAgentId, SharedAdvisoryAgentId>>;
export type AdvisoryManagementResultContract = Assert<
  Equal<BridgeAdvisoryManagementResult, SharedAdvisoryManagementResult>
>;
export type SubAgentDiagnosticContract = Assert<
  Equal<BridgeSubAgentDiagnostic, SharedSubAgentDiagnostic>
>;
