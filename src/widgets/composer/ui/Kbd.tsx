// 镜像自 Codex v26.818.41509 · kbd 徽章（app-initial `cI` 组件 button variant，
// request-input-panel Submit/Dismiss 按钮实证；class 串逐字转录，非 primary 分支）
// 契约: docs/codex-alignment/2026-08-29-composer-hints-contract.md §0.1 + §1.1
type KbdProps = {
  children: string;
};

export function Kbd({ children }: KbdProps) {
  return (
    <kbd
      aria-hidden="true"
      className="inline-flex h-4 min-w-4 items-center justify-center rounded-md border-0 bg-current/10 px-1.5 py-0 font-sans text-xs leading-4 text-current shadow-none"
    >
      {children}
    </kbd>
  );
}
