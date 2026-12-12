import { useCallback, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  botAttachmentKey,
  collectBotAttachments,
  type BotAttachment,
} from '../model/botAttachments';
import { isCliBackedDirectCard } from '../model/botBackendConfig';
import type { BotShellController } from './useBotShell';

export interface UseBotAttachmentsOptions {
  controller: BotShellController;
  draftKey: string;
  cliBacked: boolean;
  cliAttachmentHint: string;
  attachmentFailedLabel: string;
  aliveRef: MutableRefObject<boolean>;
}

export function useBotAttachments({
  controller: c,
  draftKey,
  cliBacked,
  cliAttachmentHint,
  attachmentFailedLabel,
  aliveRef,
}: UseBotAttachmentsOptions) {
  const [attachments, setAttachmentState] = useState<BotAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  const setAttachments = useCallback(
    (update: BotAttachment[] | ((value: BotAttachment[]) => BotAttachment[])) => {
      setAttachmentState((current) => {
        const next = typeof update === 'function' ? update(current) : update;
        attachmentsRef.current = next;
        return next;
      });
    },
    []
  );
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const transferGeneration = useRef(0);
  const pickerGeneration = useRef<number | null>(null);
  const pendingTransfers = useRef<Promise<void>[]>([]);
  const [collecting, setCollecting] = useState(0);
  const [attachmentError, setAttachmentError] = useState('');

  const resetDrag = useCallback(() => {
    dragDepth.current = 0;
    setDragging(false);
  }, []);

  useLayoutEffect(() => {
    transferGeneration.current += 1;
    setAttachments([]);
    setAttachmentError('');
    setCollecting(0);
    pendingTransfers.current = [];
    resetDrag();
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('drop', resetDrag);
    return () => {
      transferGeneration.current += 1;
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('drop', resetDrag);
    };
  }, [draftKey, resetDrag, setAttachments]);

  const sendAttachedPrompt = useCallback(
    async (text: string) => {
      const generation = transferGeneration.current;
      if (pendingTransfers.current.length) await Promise.all(pendingTransfers.current);
      if (!aliveRef.current || generation !== transferGeneration.current) return false;
      const sent = attachmentsRef.current;
      if (sent.length && c.selectedBot && isCliBackedDirectCard(c.selectedBot)) {
        setAttachmentError(cliAttachmentHint);
        return false;
      }
      const accepted = await c.sendPrompt(text, sent);
      if (accepted && aliveRef.current && generation === transferGeneration.current) {
        const ids = new Set(sent.map((item) => item.id));
        setAttachments((value) => value.filter((item) => !ids.has(item.id)));
      }
      return accepted;
    },
    [aliveRef, c, cliAttachmentHint, setAttachments]
  );

  const addAttachments = useCallback(
    (data: DataTransfer) => {
      if (cliBacked) {
        setAttachmentError(cliAttachmentHint);
        return;
      }
      const generation = transferGeneration.current;
      setAttachmentError('');
      setCollecting((value) => value + 1);
      const pending = collectBotAttachments(data)
        .then((items) => {
          if (!aliveRef.current || generation !== transferGeneration.current) return;
          setAttachments((value) => {
            const keys = new Set(value.map(botAttachmentKey));
            return [...value, ...items.filter((item) => !keys.has(botAttachmentKey(item)))];
          });
        })
        .catch(() => {
          if (aliveRef.current && generation === transferGeneration.current)
            setAttachmentError(attachmentFailedLabel);
        })
        .finally(() => {
          if (aliveRef.current && generation === transferGeneration.current) {
            setCollecting((value) => value - 1);
            pendingTransfers.current = pendingTransfers.current.filter(
              (value) => value !== pending
            );
          }
        });
      pendingTransfers.current.push(pending);
    },
    [aliveRef, attachmentFailedLabel, cliAttachmentHint, cliBacked, setAttachments]
  );

  return {
    attachments,
    attachmentsRef,
    setAttachments,
    dragging,
    setDragging,
    dragDepth,
    transferGeneration,
    pickerGeneration,
    collecting,
    attachmentError,
    setAttachmentError,
    sendAttachedPrompt,
    addAttachments,
    resetDrag,
  };
}
