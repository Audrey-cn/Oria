import { formatBotUserError } from '../model/botErrorFormatting';
import { useMemo, useState, type FormEvent } from 'react';
import type { BotGroupsController } from '../hooks/useBotGroups';
import { groupCandidates } from '../model/groupCandidates';
import type { BotGroupMemberInput } from '../model/groupTypes';
import { botStrings } from '../model/strings';
import type { BotCardView, BotLanguage } from '../model/types';
import { BotGlassModal } from './BotGlassModal';
import { BotOrb } from './BotOrb';

const copy = {
  en: {
    title: 'New Group',
    name: 'Group name',
    create: 'Create Group',
    members: 'Members',
    hint: 'Choose 2–6 Bots',
    routing: 'Routing',
    lead: 'Lead / Chief',
    everyone: 'Everyone',
    leadMember: 'Lead member',
    purpose: 'Shared purpose (optional)',
    seatable: 'Ready to join',
    unserved: 'Not served',
    unknown: 'Availability unknown',
    warning:
      'Some selected profiles are not served by this gateway. They can be added, but cannot respond until their profiles are served.',
    failure: 'Group creation failed. Try again.',
  },
  zh: {
    title: '新建群聊',
    name: '群组名称',
    create: '创建群组',
    members: '成员',
    hint: '选择 2–6 个 Bot',
    routing: '路由模式',
    lead: 'Lead / Chief 路由',
    everyone: '全员轮答 (Everyone)',
    leadMember: 'Lead 成员',
    purpose: '共同目标（可选）',
    seatable: '可加入',
    unserved: '尚未提供服务',
    unknown: '可用状态未知',
    warning: '部分已选配置尚未由当前网关提供服务。可以加入群聊，但在这些配置获得服务前无法回复。',
    failure: '创建群聊失败，请重试。',
  },
};

export function BotGroupCreateModal({
  language,
  controller: c,
  cards,
  onClose,
}: {
  language: BotLanguage;
  controller: BotGroupsController;
  cards: readonly BotCardView[];
  onClose: () => void;
}) {
  const t = copy[language];
  const common = botStrings(language);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [routing, setRouting] = useState<'lead' | 'everyone'>('lead');
  const [chosenLead, setChosenLead] = useState('');
  const [purpose, setPurpose] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const candidates = useMemo(() => groupCandidates(cards), [cards]);
  const members = selected
    .flatMap((id) => candidates.filter((member) => member.member_id === id))
    .sort((a, b) => Number(b.profile === 'default') - Number(a.profile === 'default'));
  const lead =
    members.find((member) => member.member_id === chosenLead)?.member_id ??
    members.find((member) => member.profile === 'default')?.member_id ??
    members[0]?.member_id ??
    '';
  const served = c.capabilities?.seatable_profiles;
  const seatable = (member: BotGroupMemberInput) =>
    served == null
      ? undefined
      : served.some(
          (profile) =>
            profile.toLocaleLowerCase() === (member.profile || 'default').toLocaleLowerCase()
        );
  const busy = submitting || c.creating;
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || members.length < 2 || members.length > 6 || busy) return;
    setSubmitting(true);
    setLocalError('');
    try {
      if (
        await c.createGroupRoom({
          name: name.trim(),
          members,
          routing,
          lead_member_id: routing === 'lead' ? lead : '',
          ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
        })
      )
        onClose();
    } catch (error) {
      setLocalError(formatBotUserError(error, language) || t.failure);
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <BotGlassModal title={t.title} onClose={onClose} busy={busy}>
      <form
        className="bot-group-modal-form"
        onSubmit={(event) => {
          void create(event);
        }}
      >
        <label className="bot-group-modal-field">
          {t.name}
          <input
            data-modal-autofocus
            autoFocus
            aria-label={t.name}
            placeholder={t.name}
            maxLength={64}
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
          />
        </label>
        <fieldset disabled={busy}>
          <legend>
            {t.members} <span>· {t.hint}</span>
          </legend>
          <div className="bot-group-modal-candidates">
            {candidates.map((member) => (
              <label
                key={member.member_id}
                className="bot-group-modal-candidate"
                data-selected={selected.includes(member.member_id)}
              >
                <input
                  type="checkbox"
                  aria-label={`${member.display_name} @${member.handle} · ${seatable(member) === undefined ? t.unknown : seatable(member) ? t.seatable : t.unserved}`}
                  checked={selected.includes(member.member_id)}
                  disabled={members.length >= 6 && !selected.includes(member.member_id)}
                  onChange={(event) =>
                    setSelected((value) =>
                      event.target.checked
                        ? [...value, member.member_id]
                        : value.filter((id) => id !== member.member_id)
                    )
                  }
                />
                <span aria-hidden="true" className="bot-group-modal-member-orb">
                  <BotOrb
                    slug={member.profile === 'default' ? null : member.profile}
                    language={language}
                  />
                </span>
                <span className="bot-group-modal-member-copy">
                  <strong>{member.display_name}</strong>
                  <small>@{member.handle}</small>
                  <small
                    className="bot-group-seat-status"
                    data-unserved={seatable(member) === false}
                  >
                    {seatable(member) === undefined
                      ? t.unknown
                      : seatable(member)
                        ? t.seatable
                        : t.unserved}
                  </small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {members.some((member) => seatable(member) === false) && (
          <p role="status" className="bot-group-modal-warning">
            {t.warning}
          </p>
        )}
        <div className="bot-group-modal-columns">
          <label className="bot-group-modal-field">
            {t.routing}
            <select
              aria-label={t.routing}
              value={routing}
              disabled={busy}
              onChange={(event) => setRouting(event.target.value as 'lead' | 'everyone')}
            >
              <option value="lead">{t.lead}</option>
              <option value="everyone">{t.everyone}</option>
            </select>
          </label>
          {routing === 'lead' && (
            <label className="bot-group-modal-field">
              {t.leadMember}
              <select
                aria-label={t.leadMember}
                value={lead}
                disabled={busy || !members.length}
                onChange={(event) => setChosenLead(event.target.value)}
              >
                {!members.length && <option value="">—</option>}
                {members.map((member) => (
                  <option key={member.member_id} value={member.member_id}>
                    {member.display_name} · @{member.handle}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label className="bot-group-modal-field">
          {t.purpose}
          <textarea
            aria-label={t.purpose}
            rows={3}
            value={purpose}
            onChange={(event) => setPurpose(event.target.value)}
            disabled={busy}
          />
        </label>
        {(localError || c.error) && (
          <p role="alert" className="bot-error">
            {localError || c.error}
          </p>
        )}
        <div className="bot-group-modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            {common.cancel}
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim() || members.length < 2 || members.length > 6}
          >
            {busy ? common.loading : t.create}
          </button>
        </div>
      </form>
    </BotGlassModal>
  );
}
