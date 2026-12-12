import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from 'react';
import type {
  CompanionScreenLookupResult,
  CompanionScreenRequest,
} from '../../electron/shared/companion';
import { readDroppedFile, type CompanionPendingDrop } from './companionPeek';

type Screenshot = Extract<CompanionScreenLookupResult, { ok: true }>;
type Attachment =
  | (CompanionPendingDrop & { screen?: never })
  | { screen: Screenshot; artifact?: never; file?: never };
export type CompanionDraft = { input: string; attachment: Attachment | null; sentId?: string };
const emptyDraft: CompanionDraft = { input: '', attachment: null };

export function useCompanionDraft(
  scope: string,
  blocked: boolean,
  en: boolean,
  screenReady: boolean
) {
  const [drafts, setDrafts] = useState(new Map<string, CompanionDraft>());
  const currentDraft = drafts.get(scope) ?? emptyDraft;
  const [lookupIssue, setLookupIssue] = useState<Exclude<
    CompanionScreenLookupResult,
    Screenshot
  > | null>(null);
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const invalidate = useCallback(() => {
    revision.current++;
  }, []);
  // Invalidate pending readers synchronously on a scope change, including A → B → A.
  useLayoutEffect(() => {
    setLookupIssue(null);
    setReadError('');
    setBusy(false);
    return invalidate;
  }, [scope, blocked, invalidate]);

  const update = useCallback((key: string, edit: (value: CompanionDraft) => CompanionDraft) => {
    setDrafts((previous) => {
      const current = previous.get(key) ?? emptyDraft;
      const value = edit(current);
      if (value === current) return previous;
      const next = new Map(previous);
      if (value.input || value.attachment || value.sentId) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }, []);
  const setInput = useCallback(
    (value: SetStateAction<string>) => {
      update(scope, (draft) => ({
        input: typeof value === 'function' ? value(draft.input) : value,
        attachment: draft.attachment,
      }));
    },
    [scope, update]
  );
  const dismissIssue = useCallback(() => {
    revision.current++;
    setBusy(false);
    setLookupIssue(null);
    setReadError('');
  }, []);
  const attach = useCallback(
    (attachment: Attachment | null) => {
      dismissIssue();
      update(scope, ({ input }) => ({ input, attachment }));
    },
    [scope, dismissIssue, update]
  );
  const beginSend = (sentId: string) => {
    dismissIssue();
    update(scope, () => ({ ...emptyDraft, sentId }));
  };
  const settleSend = useCallback(
    (key: string, sentId: string, restore?: CompanionDraft) => {
      // A later edit or a newer submission takes precedence over a delayed failure.
      update(key, (draft) => (draft.sentId === sentId ? (restore ?? emptyDraft) : draft));
    },
    [update]
  );

  const capture = useCallback(
    async (request?: CompanionScreenRequest) => {
      const api = window.electronAPI?.companion;
      if (blocked || api?.surface !== 'companion') return;
      const ticket = ++revision.current;
      setBusy(true);
      setReadError('');
      try {
        const result = await api.screenLookup({ ...request, english: en });
        if (ticket !== revision.current) return;
        if (result.ok) attach({ screen: result });
        else setLookupIssue(result);
      } catch {
        if (ticket === revision.current) setLookupIssue({ ok: false, error: 'capture-failed' });
      } finally {
        if (ticket === revision.current) setBusy(false);
      }
    },
    [blocked, en, attach]
  );
  useEffect(() => {
    const api = window.electronAPI?.companion;
    // The preload queues cold-start shortcuts until the first mission arrives.
    if (screenReady && api?.surface === 'companion')
      return api.onTriggerScreenLookup?.(() => void capture());
  }, [capture, screenReady]);

  const readDrop = async (data: DataTransfer) => {
    if (blocked) return;
    const ticket = ++revision.current;
    setBusy(true);
    try {
      const value = await readDroppedFile(data);
      if (ticket === revision.current && value) attach(value);
    } catch {
      if (ticket === revision.current)
        setReadError(en ? 'Could not read the file' : '无法读取文件');
    } finally {
      if (ticket === revision.current) setBusy(false);
    }
  };
  useEffect(() => {
    // Discard pre-upgrade unscoped material. Never hydrate it into a conversation.
    localStorage.removeItem('oria:companion:pending-drop');
    localStorage.removeItem('oria.companion.pendingPeek');
  }, []);
  useEffect(() => {
    const api = window.electronAPI?.companion;
    if (api?.surface !== 'companion' || !api.takeDrop || blocked || !screenReady) return;
    const take = () => {
      const ticket = revision.current;
      void api
        .takeDrop(scope)
        .then((drop) => {
          if (drop && drop.scope === scope && ticket === revision.current) {
            attach({ artifact: drop.artifact, file: drop.file });
          }
        })
        .catch(() => {
          if (ticket === revision.current)
            setReadError(en ? 'Could not receive the file' : '无法接收附件');
        });
    };
    const unsubscribe = api.onLayoutState?.((layout) => {
      if (layout.expanded) take();
    });
    // Do not consume the one-shot slot in a discarded StrictMode mount.
    let live = true;
    queueMicrotask(() => {
      if (live) take();
    });
    return () => {
      live = false;
      unsubscribe?.();
    };
  }, [scope, blocked, en, attach, screenReady]);
  const attachment = blocked ? null : currentDraft.attachment;
  return {
    currentDraft,
    input: currentDraft.input,
    setInput,
    peek: attachment?.artifact,
    droppedFile: attachment?.file,
    visibleLookup: attachment?.screen ?? null,
    lookupIssue,
    readError,
    busy,
    capture,
    dismissIssue,
    removeAttachment: () => attach(null),
    readDrop,
    beginSend,
    settleSend,
  };
}
