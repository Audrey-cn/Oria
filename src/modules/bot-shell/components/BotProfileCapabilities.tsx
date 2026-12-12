import type { BotProfileEditor } from '../hooks/useBotProfileSettings';

export function BotProfileCapabilities({ editor, zh }: { editor: BotProfileEditor; zh: boolean }) {
  const {
    draft,
    changeCapabilities,
    saveCapabilities,
    busy,
    capabilitiesDirty,
    emptyCustomToolsets,
    capabilitiesSaving,
    capabilitiesFeedback,
    capabilitiesError,
  } = editor;
  if (!draft)
    return (
      <p className="bot-info-detail">
        {zh
          ? '当前无法读取此角色的能力配置。'
          : 'Capability settings are unavailable for this Bot.'}
      </p>
    );
  return (
    <details className="bot-profile-capabilities">
      <summary className="bot-disclosure-summary">
        {zh
          ? `可用能力 · 技能 ${draft.skills.filter((item) => item.enabled).length} · 工具集 ${draft.toolsetsPinned ? draft.toolsets.filter((item) => item.enabled).length : '默认'} · MCP ${draft.mcpServers.filter((item) => item.enabled).length}`
          : `Capabilities · Skills ${draft.skills.filter((item) => item.enabled).length} · Toolsets ${draft.toolsetsPinned ? draft.toolsets.filter((item) => item.enabled).length : 'default'} · MCP ${draft.mcpServers.filter((item) => item.enabled).length}`}
      </summary>
      <fieldset>
        <legend>MCP</legend>
        <p className="bot-info-detail">
          {zh
            ? '与工作台共用 MCP 服务池，可按此角色独立启停'
            : 'Shared with Workbench MCP pool; toggle per Bot'}
        </p>
        {draft.mcpServers.length === 0 && (
          <p className="bot-info-detail">
            {zh ? '没有 MCP 服务器。' : 'No MCP servers configured.'}
          </p>
        )}
        {draft.mcpServers.map((server, index) => (
          <label className="bot-profile-toggle" key={server.name}>
            <input
              type="checkbox"
              checked={server.enabled}
              onChange={(event) =>
                changeCapabilities({
                  mcpServers: draft.mcpServers.map((item, i) =>
                    i === index ? { ...item, enabled: event.target.checked } : item
                  ),
                })
              }
            />
            <span>
              {server.name}
              <small>{server.transport}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>{zh ? '技能' : 'Skills'}</legend>
        {draft.skills.length === 0 && (
          <p className="bot-info-detail">{zh ? '没有已安装的技能。' : 'No skills installed.'}</p>
        )}
        {draft.skills.map((skill, index) => (
          <label className="bot-profile-toggle" key={skill.name}>
            <input
              type="checkbox"
              checked={skill.enabled}
              onChange={(event) =>
                changeCapabilities({
                  skills: draft.skills.map((item, i) =>
                    i === index ? { ...item, enabled: event.target.checked } : item
                  ),
                })
              }
            />
            <span>{skill.name}</span>
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>{zh ? '工具集' : 'Toolsets'}</legend>
        <label className="bot-profile-toggle">
          <input
            type="checkbox"
            checked={!draft.toolsetsPinned}
            onChange={(event) => changeCapabilities({ toolsetsPinned: !event.target.checked })}
          />
          <span>{zh ? '使用默认工具集' : 'Use default toolsets'}</span>
        </label>
        {!draft.toolsetsPinned && (
          <p className="bot-info-detail">
            {zh
              ? '使用 Oria 默认工具集，关闭后可自定义。'
              : 'Uses Oria default toolsets. Turn off to customize.'}
          </p>
        )}
        {draft.toolsetsPinned &&
          draft.toolsets.map((toolset, index) => (
            <label className="bot-profile-toggle" key={toolset.name}>
              <input
                type="checkbox"
                checked={toolset.enabled}
                onChange={(event) => {
                  const toolsets = draft.toolsets.map((item, i) =>
                    i === index ? { ...item, enabled: event.target.checked } : item
                  );
                  changeCapabilities({
                    toolsets,
                    toolsetsPinned: toolsets.some((item) => item.enabled),
                  });
                }}
              />
              <span>{toolset.name}</span>
            </label>
          ))}
        <p className="bot-info-detail">
          {emptyCustomToolsets
            ? zh
              ? '请选择至少一个工具集，或使用默认工具集。'
              : 'Choose at least one toolset, or use defaults.'
            : zh
              ? '未选择工具集时将恢复默认。'
              : 'Selecting no toolsets restores defaults.'}
        </p>
      </fieldset>
      <div className="bot-profile-save-row">
        <button
          type="button"
          disabled={busy || !capabilitiesDirty || emptyCustomToolsets}
          onClick={() => {
            void saveCapabilities();
          }}
        >
          {capabilitiesSaving
            ? zh
              ? '正在保存…'
              : 'Saving…'
            : zh
              ? '保存能力'
              : 'Save capabilities'}
        </button>
        {capabilitiesFeedback && <span role="status">{capabilitiesFeedback}</span>}
      </div>
      {capabilitiesError && (
        <p role="alert" className="bot-error">
          {capabilitiesError}
        </p>
      )}
    </details>
  );
}
