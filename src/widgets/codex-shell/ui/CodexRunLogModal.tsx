import { useEffect, useMemo, useState } from 'react';
import type { AgentRunEvent, RunContextItem } from '../../../entities/run';
import type { RunStatusDigest } from '../../../features/run-activity';
import type { AppSettings } from '../../../types';
import Modal from '../../../shared/ui/Modal';
import {
  ActivityEventDetailView,
  buildActivityDetailRows,
  ProgressPopoverActivityDetails,
} from './ProgressTimeline';

interface CodexRunLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  language: AppSettings['language'];
  statusDigest: RunStatusDigest;
  runEvents: AgentRunEvent[];
  activeEventId?: string;
  sessionId?: string;
  onOpenContextItem?: (item: RunContextItem) => void;
}

export function CodexRunLogModal({
  isOpen,
  onClose,
  language,
  statusDigest,
  runEvents,
  activeEventId,
  sessionId,
  onOpenContextItem,
}: CodexRunLogModalProps) {
  const [selectedRowId, setSelectedRowId] = useState<string>();
  useEffect(() => setSelectedRowId(undefined), [sessionId, isOpen]);
  const rows = useMemo(
    () => buildActivityDetailRows({ activeEventId, language, runEvents, statusDigest }),
    [activeEventId, language, runEvents, statusDigest]
  );
  const selectedRow = rows.find((row) => row.id === selectedRowId);
  const title = language === 'zh' ? '完整运行日志' : 'Full run log';
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} size="lg">
      <div className="max-h-[70vh] overflow-y-auto px-4 pb-4" data-workbench-run-log>
        {selectedRow ? (
          <ActivityEventDetailView
            language={language}
            row={selectedRow}
            onBack={() => setSelectedRowId(undefined)}
            onOpenContextItem={onOpenContextItem}
          />
        ) : (
          <ProgressPopoverActivityDetails
            isOpen
            onToggle={onClose}
            rows={rows}
            showLabel={title}
            hideLabel={language === 'zh' ? '关闭运行日志' : 'Close run log'}
            title={title}
            onSelectRow={(row) => setSelectedRowId(row.id)}
          />
        )}
      </div>
    </Modal>
  );
}
