import { create } from 'zustand';

interface ConfirmState {
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  resolve: ((value: boolean) => void) | null;
}

interface ConfirmStore {
  state: ConfirmState | null;
  showConfirm: (options: {
    message: string;
    title?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
  }) => Promise<boolean>;
  resolveConfirm: (value: boolean) => void;
}

export const useConfirmStore = create<ConfirmStore>((set, get) => ({
  state: null,
  showConfirm: ({ message, title, confirmLabel, cancelLabel, danger = true }) =>
    new Promise<boolean>((resolve) => {
      set({ state: { message, title, confirmLabel, cancelLabel, danger, resolve } });
    }),
  resolveConfirm: (value: boolean) => {
    const { state } = get();
    state?.resolve?.(value);
    set({ state: null });
  },
}));
