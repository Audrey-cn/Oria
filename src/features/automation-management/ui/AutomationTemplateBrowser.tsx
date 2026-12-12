import { ArrowLeft } from 'lucide-react';
import { automationTemplates } from '../data/scheduleUtils';

interface AutomationTemplateBrowserProps {
  t: Record<string, string>;
  automationError: string;
  onBack: () => void;
  onSelectTemplate: (template: (typeof automationTemplates)[number]) => void;
}

export function AutomationTemplateBrowser({
  t,
  automationError,
  onBack,
  onSelectTemplate,
}: AutomationTemplateBrowserProps) {
  return (
    <section
      data-automation-template-layout="settings"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-panel"
    >
      <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-3">
        <button
          type="button"
          aria-label={t.automations || 'Automations'}
          onClick={onBack}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
        >
          <ArrowLeft size={16} />
        </button>
        <div className="min-w-0">
          <h3 className="truncate text-base font-medium text-text-100">
            {t.automationViewTemplates || '查看模板'}
          </h3>
          <p className="mt-0.5 text-sm text-text-400">
            {t.automationTemplatesSubtitle || '选择一个模板开始创建自动化。'}
          </p>
        </div>
      </div>

      {automationError ? (
        <div className="mx-4 mt-3 rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning">
          {automationError}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="mx-auto grid w-full max-w-3xl gap-2">
          {automationTemplates.map((template) => {
            const TemplateIcon = template.icon;
            const prompt = t[template.promptKey] || template.promptFallback;
            return (
              <button
                key={template.id}
                type="button"
                onClick={() => onSelectTemplate(template)}
                className="group flex min-h-[58px] w-full items-center gap-3 rounded-lg border border-border-subtle bg-panel px-3 py-2 text-left transition-colors hover:border-border hover:bg-control"
              >
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-text-500 group-hover:text-text-200">
                  <TemplateIcon size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-medium text-text-100">
                    {t[template.nameKey] || template.nameFallback}
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-text-400">{prompt}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
