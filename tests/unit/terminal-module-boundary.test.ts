import { describe, expect, it } from 'vitest';
import * as legacyTerminalSessions from '../../src/modules/chat-shell/hooks/useTerminalSessions';
import * as terminalEventStream from '../../src/modules/chat-shell/model/terminal-event-stream';
import * as terminalSessionCoordinator from '../../src/modules/chat-shell/model/terminal-session-coordinator';

describe('terminal event-stream module boundary', () => {
  it('keeps the legacy hook exports as compatibility aliases', () => {
    expect(legacyTerminalSessions.TerminalEventBacklog).toBe(
      terminalEventStream.TerminalEventBacklog
    );
    expect(legacyTerminalSessions.consumeTerminalCompletionData).toBe(
      terminalEventStream.consumeTerminalCompletionData
    );
    expect(legacyTerminalSessions.finalizePendingTerminalCreate).toBe(
      terminalEventStream.finalizePendingTerminalCreate
    );
    expect(legacyTerminalSessions.mergeTerminalEventStreams).toBe(
      terminalEventStream.mergeTerminalEventStreams
    );
    expect(legacyTerminalSessions.settleTerminalFlightBacklog).toBe(
      terminalEventStream.settleTerminalFlightBacklog
    );
  });

  it('keeps the legacy coordinator exports as compatibility aliases', () => {
    expect(legacyTerminalSessions.buildTerminalCreateRequest).toBe(
      terminalSessionCoordinator.buildTerminalCreateRequest
    );
    expect(legacyTerminalSessions.buildTerminalReconnectRequest).toBe(
      terminalSessionCoordinator.buildTerminalReconnectRequest
    );
    expect(legacyTerminalSessions.planTerminalWorkspaceSwitch).toBe(
      terminalSessionCoordinator.planTerminalWorkspaceSwitch
    );
    expect(legacyTerminalSessions.reconcileTerminalReconnectState).toBe(
      terminalSessionCoordinator.reconcileTerminalReconnectState
    );
    expect(legacyTerminalSessions.replayTerminalSequencedEvents).toBe(
      terminalSessionCoordinator.replayTerminalSequencedEvents
    );
    expect(legacyTerminalSessions.reconcileTerminalReconnectFailureState).toBe(
      terminalSessionCoordinator.reconcileTerminalReconnectFailureState
    );
    expect(legacyTerminalSessions.reconcileCreatedTerminalState).toBe(
      terminalSessionCoordinator.reconcileCreatedTerminalState
    );
    expect(legacyTerminalSessions.commitTerminalCoordinatorState).toBe(
      terminalSessionCoordinator.commitTerminalCoordinatorState
    );
    expect(legacyTerminalSessions.selectTerminalSessionsForTask).toBe(
      terminalSessionCoordinator.selectTerminalSessionsForTask
    );
  });
});
