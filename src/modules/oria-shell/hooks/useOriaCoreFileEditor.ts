import { useEffect, useSyncExternalStore } from 'react';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';

interface FileDraft {
  content: string;
  savedContent: string;
  observedContent: string;
  editing: boolean;
  saving: boolean;
  error: string | null;
  diskChanged: boolean;
  generation: symbol;
}

// Renderer-lifetime drafts survive tab switches, including preview unmounts.
// Keys include the session and root so identical paths in different sessions
// never exchange buffers or pending save results.
const drafts = new Map<string, FileDraft>();
const listeners = new Set<() => void>();
const activeDrafts = new Map<string, number>();
let dirtyKeys: ReadonlySet<string> = new Set();
function update(key: string, patch: Partial<FileDraft>) {
  drafts.set(key, { ...drafts.get(key)!, ...patch });
  const draft = drafts.get(key)!;
  const dirty = draft.content !== draft.savedContent;
  if (dirtyKeys.has(key) !== dirty) {
    const next = new Set(dirtyKeys);
    if (dirty) next.add(key);
    else next.delete(key);
    dirtyKeys = next;
  }
  listeners.forEach((listener) => listener());
}

export function oriaCoreFileEditorKey(
  sessionId: string | undefined,
  workspaceRoot: string | undefined,
  path: string
) {
  return JSON.stringify([sessionId, workspaceRoot, path]);
}

export function useOriaCoreDirtyFileKeys() {
  return useSyncExternalStore(
    subscribe,
    () => dirtyKeys,
    () => dirtyKeys
  );
}

export function discardOriaCoreFileDraft(key: string) {
  const draft = drafts.get(key);
  if (!draft) return;
  update(key, {
    content: draft.observedContent,
    savedContent: draft.observedContent,
    editing: false,
    saving: false,
    error: null,
    diskChanged: false,
    // A late save completion must not resurrect the discarded buffer.
    generation: Symbol(),
  });
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isEditableWorkspacePath(filePath: string, workspaceRoot?: string): boolean {
  if (!workspaceRoot || /\0/.test(filePath + workspaceRoot)) return false;
  const normalize = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '');
  let file = normalize(filePath);
  let root = normalize(workspaceRoot);
  if (!/^(?:\/|[a-z]:\/)/i.test(file) || !/^(?:\/|[a-z]:\/)/i.test(root || '/')) return false;
  if ([...file.split('/'), ...root.split('/')].some((part) => part === '..' || part === '.'))
    return false;
  if (/^[a-z]:/i.test(root) || root.startsWith('//')) {
    root = root.toLowerCase();
    file = file.toLowerCase();
  }
  return file !== root && file.startsWith(`${root}/`);
}

export function useOriaCoreFileEditor(key: string, diskContent: string) {
  if (!drafts.has(key)) {
    drafts.set(key, {
      content: diskContent,
      savedContent: diskContent,
      observedContent: diskContent,
      editing: false,
      saving: false,
      error: null,
      diskChanged: false,
      generation: Symbol(),
    });
  }
  const draft = useSyncExternalStore(
    subscribe,
    () => drafts.get(key)!,
    () => drafts.get(key)!
  );
  useEffect(() => {
    activeDrafts.set(key, (activeDrafts.get(key) ?? 0) + 1);
    return () => {
      activeDrafts.set(key, (activeDrafts.get(key) ?? 1) - 1);
      queueMicrotask(() => {
        if (activeDrafts.get(key)) return;
        activeDrafts.delete(key);
        const current = drafts.get(key);
        // Release clean, acknowledged previews. Keep dirty / pending buffers
        // and a just-saved buffer until the parent has read the saved bytes.
        if (
          current &&
          !current.saving &&
          current.content === current.savedContent &&
          current.savedContent === current.observedContent
        )
          drafts.delete(key);
      });
    };
  }, [key]);
  useEffect(() => {
    const current = drafts.get(key)!;
    if (current.observedContent === diskContent) return;
    const dirty = current.content !== current.savedContent;
    update(
      key,
      dirty || current.saving
        ? { observedContent: diskContent, diskChanged: diskContent !== current.savedContent }
        : {
            observedContent: diskContent,
            content: diskContent,
            savedContent: diskContent,
            diskChanged: false,
          }
    );
  }, [key, diskContent]);

  return {
    ...draft,
    dirty: draft.content !== draft.savedContent,
    setEditing: (editing: boolean) => update(key, { editing }),
    setContent: (content: string) => update(key, { content }),
    reloadFromDisk: () => {
      const current = drafts.get(key)!;
      if (current.saving) return;
      update(key, {
        content: current.observedContent,
        savedContent: current.observedContent,
        diskChanged: false,
        error: null,
      });
    },
    save: async (write: (content: string) => Promise<{ success: boolean; error?: string }>) => {
      const submitted = drafts.get(key)!;
      if (
        submitted.saving ||
        (submitted.content === submitted.savedContent && !submitted.diskChanged)
      )
        return false;
      update(key, { saving: true, error: null });
      try {
        const result = await write(submitted.content);
        if (!result?.success) throw new Error(result?.error || 'Unable to save file.');
        oriaCoreInvalidationBus.emit(['workspace']);
        const current = drafts.get(key)!;
        if (current?.generation !== submitted.generation) return false;
        update(key, {
          savedContent: submitted.content,
          saving: false,
          error: null,
          diskChanged:
            current.observedContent !== submitted.observedContent &&
            current.observedContent !== submitted.content,
        });
        return true;
      } catch (error) {
        if (drafts.get(key)?.generation !== submitted.generation) return false;
        update(key, {
          saving: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
  };
}
