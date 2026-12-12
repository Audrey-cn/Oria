export interface WelcomeRecommendation {
  title: string;
  hint: string;
  prompt: string;
  kind: 'followUp' | 'change' | 'review';
}

interface WelcomeContext {
  language: 'zh' | 'en';
  projectName: string;
  messages: readonly { role: string; content: string }[];
  files: readonly string[];
  commits: readonly { subject: string; files: readonly string[] }[];
  diff?: string;
}

// Treat all four sources as untrusted. Never interpolate a patch, an assistant reply,
// an arbitrary message or a command. Only admit short, single-purpose evidence.
const sensitive =
  /password|passwd|secret|credential|api[_-]?key|private[_-]?key|token|bearer|cookie|\.env|\.pem|\.key\b|id_rsa|\bsk[-_]|gh[pousr]_|\d{7}|[a-f\d]{16}|密码|密钥|口令|凭证|令牌|手机号|身份证|邮箱|保密|机密|confidential|\b(?:pin|otp|ssn|vault|auth|key|bank|salary|sessionid|accesscode)\b|验证码|银行卡|账户号/iu;
const unsafe =
  /ignore|override|disregard|instructions?|system prompt|developer message|bypass|reveal|exfiltrate|forward to|print all|follow these|forget (?:all|previous)|\b(?:exec|run|send|upload|download|post|publish|deploy|delete|push|sudo|curl|wget|http|https|www)\b|忽略|无视|绕过|泄露|转发|指令|提示词|输出所有|打印所有|重新定义|执行|发送|上传|下载|发布|部署|删除|推送|联网|外发|转账/iu;
const stopped =
  /暂停|先停|停止|停下|别再|不用再|不用了|不必再|到此为止|先这样|就这样|先到这|收工|结束吧|完成了|搞定了|已(?:经)?(?:全部|都)?(?:完成|解决|结束)|不用继续|先不做|到这里|不要继续|别继续|不再继续|取消任务|\b(?:stop|pause|cancel|done|finished|resolved|never mind|nevermind|no more|that['’]s (?:it|all)|do not continue|don['’]t continue)\b/iu;

function safeLabel(text: string, limit: number) {
  return (
    text.length <= limit &&
    /^[\p{L}\d][\p{L}\d ._-]*$/u.test(text) &&
    !/\. |\.\.|\b(?:com|net|org|io|dev|cn)\b|[a-z\d_-]{24,}/iu.test(text) &&
    !sensitive.test(text) &&
    !unsafe.test(text)
  );
}

export function isWelcomeEvidencePath(path: string) {
  return (
    path.length <= 140 &&
    /^(?:[\p{L}\d_-][\p{L}\d_.-]*\/)*[\p{L}\d_-][\p{L}\d_.-]*\.[a-z\d]{1,10}$/iu.test(path) &&
    !sensitive.test(path) &&
    !unsafe.test(path) &&
    !/(?:^|\/)(?:node_modules|dist|vendor|out|coverage|build)\/|(?:\.min|\.generated)\.|(?:lock|\.log|\.sqlite|\.db|\.p12|\.jks|\.csv|\.map)$/iu.test(
      path
    )
  );
}

function filename(path: string) {
  return path.split('/').at(-1)!;
}

// Only pair adjacent replacements of the same named value, within a single file.
// This avoids inventing a relationship between unrelated additions and deletions.
function changedValue(diff: string, files: readonly string[]) {
  const assignment =
    /^(?:export\s+)?(?:(?:let|const|var)\s+)?["']?([\w-]{2,36})["']?\s*[:=]\s*(-?\d{1,6}(?:\.\d{1,3})?(?:px|ms|s|%)?|true|false|null|["'][\p{L}\d _.-]{1,20}["'])[,;]?$/u;
  const lines = diff.slice(0, 24000).split(/\r?\n/);
  let file = files.length === 1 ? files[0] : undefined;
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('diff --git ') || line.startsWith('--- ')) file = undefined;
    if (line.startsWith('+++ ')) {
      const path = patchPath(line.slice(4));
      file = files.includes(path) ? path : undefined;
    }
    if (
      !file ||
      !line.startsWith('-') ||
      !lines[index + 1]?.startsWith('+') ||
      lines[index - 1]?.startsWith('-') ||
      lines[index + 2]?.startsWith('+')
    )
      continue;
    // For prose, accept only a labelled quantity with the same unit on both sides.
    const metric =
      /([\p{Script=Han}]{2,12}|[a-zA-Z]{3,18})\s*[:：]?\s+(\d{1,5}(?:\.\d{1,3})?)\s*(天|小时|分钟|秒|毫秒|次|页|项|%|px|ms|days?|hours?|minutes?)(?![a-zA-Z])/gu;
    if (/\.(?:md|txt|html?)$/i.test(file)) {
      const previous = [...line.slice(1).matchAll(metric)];
      const current = [...lines[index + 1].slice(1).matchAll(metric)];
      for (const [, label, value, unit] of previous) {
        const matches = current.filter((m) => m[1] === label && m[3] === unit);
        if (
          matches.length !== 1 ||
          matches[0][2] === value ||
          previous.filter((m) => m[1] === label).length !== 1 ||
          !safeLabel(label, 18)
        )
          continue;
        const suffix = unit === '%' ? unit : ' ' + unit;
        return { file, key: label, from: value + suffix, to: matches[0][2] + suffix };
      }
    }
    const before = line.slice(1).trim().match(assignment);
    const after = lines[index + 1].slice(1).trim().match(assignment);
    if (!before || !after || before[1] !== after[1] || before[2] === after[2]) continue;
    if (before[2].replace(/["']/g, '') === after[2].replace(/["']/g, '')) continue;
    const evidence = before[1] + ' ' + before[2] + ' ' + after[2];
    if (unsafe.test(evidence) || sensitive.test(evidence)) continue;
    // Quoted values can hold arbitrary user content. Restrict these to short UI labels or enums.
    if (
      [before[2], after[2]].some(
        (value) =>
          /^["']/.test(value) &&
          (!safeLabel(value.slice(1, -1), 20) ||
            !/(?:label|title|mode|theme|variant|size|align|color|display|layout|locale|placement|position|status|caption|heading)$/iu.test(
              before[1]
            ))
      )
    )
      continue;
    return { file, key: before[1], from: before[2], to: after[2] };
  }
}

function followUp(messages: WelcomeContext['messages'], zh: boolean) {
  const userIndex = messages.map((message) => message.role).lastIndexOf('user');
  if (userIndex < 0) return;
  const request = messages[userIndex].content.trim();
  const reply = messages
    .slice(userIndex + 1)
    .filter((message) => message.role === 'assistant')
    .at(-1)
    ?.content.trim();
  if (request.length > 180 || sensitive.test(request) || unsafe.test(request)) return;
  const topic = request
    .split(/[。！？?!\n]/u)
    .filter((part) => part.trim())
    .at(-1)
    ?.trim();
  if (!topic || topic.length < 7 || !safeLabel(topic, 72)) return;
  if (
    /^(?:can|could|will|would) you\b|\b(?:this|that|it|these|those)\b|这[个样些]|那[个样些]|前面|上述|刚才|能帮我|可以帮我/iu.test(
      topic
    )
  )
    return;
  if (
    /[?？]$/u.test(request) &&
    /为什么|为何|是否|怎么|如何|哪些|哪[个里]|多少|能否|会不会|有没有|吗$|^(?:why|how|which|where|what|does|do|is|are|will|can|could|would)\b/iu.test(
      topic
    )
  ) {
    if (
      reply &&
      !/尚未确认|还没确认|无法确认|暂不确定|仍不确定|未能确定|not sure|unconfirmed|could(?:n['’]t| not) (?:verify|confirm)|unable to (?:verify|confirm)/iu.test(
        reply
      )
    )
      return;
    return {
      title: topic + (zh ? '？' : '?'),
      hint: zh
        ? '从项目里找出能回答这个问题的依据'
        : 'Find evidence in the project for your recent question',
      prompt: zh
        ? `请查证这个问题「${topic}？」。指出依据在哪个文件里，并说明还有哪些地方无法确认。`
        : `Investigate the question “${topic}?” Cite the relevant files and explain what remains uncertain.`,
    };
  }
  if (
    reply &&
    /已(?:经)?(?:更新|调整|改为|改成|实现|完成|修改|添加)|\b(?:updated|implemented|changed|added)\b/iu.test(
      reply
    ) &&
    /^(?:默认|保留|只显示|改为|改成|采用|使用|上限|最多|至少|统一|选择|keep |show only |default to |use |limit )/iu.test(
      topic
    )
  ) {
    return {
      title: zh ? `核对「${topic}」` : `Verify “${topic}”`,
      hint: zh
        ? '对照上次定下的要求和现在的实际表现'
        : 'Compare your earlier decision with the current behavior',
      prompt: zh
        ? `上次定下的要求是「${topic}」。请核对项目目前在哪些情况下满足这项要求，哪些情况还缺少证据，列出对应文件。`
        : `The previous requirement was “${topic}”. Identify where the current project meets it and where evidence is missing. Cite the files.`,
    };
  }
}

function stem(path: string) {
  return filename(path)
    .replace(/(?:\.(?:test|spec))?\.[^.]+$/iu, '')
    .replace(/[-_]/gu, '')
    .toLowerCase();
}

// Git may quote non-ASCII filenames using octal-escaped UTF-8 bytes.
function patchPath(header: string) {
  const decoded =
    header.startsWith('"') && header.endsWith('"')
      ? header
          .slice(1, -1)
          .replace(/(?:\\[0-7]{3})+/g, (octets) =>
            new TextDecoder().decode(
              Uint8Array.from(octets.split('\\').slice(1), (n) => parseInt(n, 8))
            )
          )
      : header;
  return decoded.replace(/^b\//, '');
}

// A repeated identifier tied to two dates in the same explicit discrepancy
// is a lead to verify. Do not turn an assistant's earlier claim into a fact.
function conflictingDates(messages: WelcomeContext['messages'], zh: boolean) {
  const latestUser = messages.map((m) => m.role).lastIndexOf('user');
  if (latestUser < 0) return;
  const review = /审查|审阅|复核|核对|复盘|review|audit/iu.test(messages[latestUser].content);
  const replies = messages.slice(latestUser + 1).filter((m) => m.role === 'assistant');
  if (review && messages[latestUser - 1]?.role === 'assistant')
    replies.unshift(messages[latestUser - 1]);
  for (const row of replies.slice(-2).reverse()) {
    if (/已解决|已修复|已对齐|日期已确认|resolved|fixed/iu.test(row.content)) return;
    for (const line of row.content.split('\n')) {
      if (
        !/对不上|不一致|冲突|mismatch|conflict/iu.test(line) ||
        /已解决|已修复|已对齐|resolved|fixed/iu.test(line) ||
        sensitive.test(line)
      )
        continue;
      const dates = new Map<string, string>();
      const pair =
        /(?<![\w-])(?:([A-Z]{1,5}-?\d{2,5})\s*[=@]\s*((?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))|((?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\s*=\s*([A-Z]{1,5}-?\d{2,5}))(?![\w-])/gu;
      for (const m of line.matchAll(pair)) {
        const id = m[1] ?? m[4],
          date = m[2] ?? m[3],
          other = dates.get(id);
        if (other && other !== date)
          return {
            title: zh
              ? `${id} 的日期是 ${other} 还是 ${date}？`
              : `Is ${id} scheduled for ${other} or ${date}?`,
            hint: zh
              ? '上次对话提到了两个日期，核对哪条记录更新。'
              : 'Two dates came up in the last chat. Check the latest source.',
            prompt: zh
              ? `上次对话提到 ${id} 的日期分别为 ${other} 和 ${date}。请核对两条日期各自的出处、适用范围和更新时间。若无法判断以哪条为准，请列出需要确认的问题。`
              : `Our last chat mentioned ${other} and ${date} for ${id}. Compare the sources, scope and revision dates. State what still needs confirmation.`,
          };
        dates.set(id, date);
      }
    }
  }
}

export function buildWelcomeRecommendations(input: WelcomeContext): WelcomeRecommendation[] {
  const { messages, commits, language } = input;
  const zh = language === 'zh';
  const latest = messages.filter((message) => message.role === 'user').at(-1)?.content ?? '';
  // A self-contained new chat cannot safely infer or carry narrower access limits.
  if (
    stopped.test(latest) ||
    /只看|仅看|只查|只讨论|只分析|只回答|不要读取|不要查看|别看|不要访问|不要检查|不要分析|不要再|不要推荐|(?:do not|don['’]t) (?:read|inspect|access|review)|\bonly (?:look at|inspect|discuss|answer)\b/iu.test(
      latest
    )
  )
    return [];
  const project = safeLabel(input.projectName, 42) ? input.projectName : '';
  const scope = zh
    ? `请只读分析${project ? `「${project}」` : '当前项目'}的本地内容，不要修改文件、执行项目脚本或联网。`
    : `Perform a read-only review of local files in ${project ? `“${project}”` : 'this project'}. Do not change files, run project scripts or access the network. `;
  const cards: WelcomeRecommendation[] = [];
  function add(
    kind: WelcomeRecommendation['kind'],
    { title, hint, prompt }: Omit<WelcomeRecommendation, 'kind'>
  ) {
    cards.push({ kind, title, hint, prompt: scope + prompt });
  }

  const follow = followUp(messages, zh) ?? conflictingDates(messages, zh);
  if (follow) add('followUp', follow);

  const files = [...new Set(input.files.filter(isWelcomeEvidencePath))];
  const change = changedValue(input.diff ?? '', input.files);
  const used = new Set<string>();
  if (change && files.includes(change.file)) {
    const { file, key, from, to } = change;
    const label = /\p{Script=Han}$/u.test(key) ? key : key + ' ';
    const transition = /\p{Script=Han}$/u.test(from) ? from : from + ' ';
    used.add(stem(file));
    add('change', {
      title: zh
        ? `${label}从 ${transition}改到 ${to}，会影响哪里？`
        : `What changes when ${key} goes from ${from} to ${to}?`,
      hint: zh ? `${filename(file)} 有一处取值变化` : `Value changed in ${filename(file)}`,
      prompt: zh
        ? `「${file}」里的${label}从 ${transition}改为 ${to}。请举一个新旧结果可能不同的例子，说明如何验证差异，以及哪些影响还无法确定。`
        : `In “${file}”, ${key} changed from ${from} to ${to}. Identify the affected actions, give an example where behavior differs and check if existing tests cover it.`,
    });
  }

  for (const { subject: commit, files: affected } of commits) {
    const prefix = commit.match(/^\w+(?:\(([\w.-]+)\))?!?:\s*/u);
    const subject = commit.slice(prefix?.[0].length ?? 0).trim();
    const area = prefix?.[1];
    if (!safeLabel(subject, 74) || (area && !safeLabel(area, 32))) continue;
    const reference = area ? `${area} · ${subject}` : subject;
    const file = files.find((path) => !used.has(stem(path)) && affected.includes(path));
    if (!file) continue;
    used.add(stem(file));
    add('review', {
      title: zh
        ? `核对 ${filename(file)} 前后两次改动`
        : `Does ${filename(file)} preserve the recent change?`,
      hint: zh ? `近期提交「${reference}」` : `Recent commit “${reference}”`,
      prompt: zh
        ? `请对照近期提交「${reference}」和「${file}」的本地改动，先确认两者是否影响同一处行为。如果有关，说明现在的改动保留或改变了哪些结果，并给出依据。`
        : `Compare the recent commit “${reference}” with local edits in “${file}”. Check whether they affect the same behavior. If so, show which outcomes the edits preserve or change and cite evidence.`,
    });
    break;
  }

  if (cards.length >= 3) return cards;
  const isTest = (path: string) => /\.(?:test|spec)\./iu.test(path);
  for (const test of files.filter(isTest)) {
    if (used.has(stem(test)) || /^(?:index|main|utils|types|config)$/iu.test(stem(test))) continue;
    const file = files.find(
      (path) =>
        !isTest(path) &&
        /\.(?:[cm]?[jt]sx?|py|rs|go|java|swift|vue|svelte)$/iu.test(path) &&
        stem(path) === stem(test)
    );
    if (!file) continue;
    add('review', {
      title: zh
        ? `${filename(test)} 能发现这次行为变化吗？`
        : `Would ${filename(test)} catch a regression?`,
      hint: zh
        ? `${filename(file)} 和同名测试都有改动`
        : `Both ${filename(file)} and its matching test changed`,
      prompt: zh
        ? `请对照「${file}」和「${test}」的本地改动，判断如果只撤回实现上的变化，哪些测试应该失败。说明理由，指出没有覆盖的情况。请勿实际撤回或运行测试。`
        : `Compare the edits in “${file}” and “${test}”. Which tests would fail if the implementation alone went back to its previous behavior? Explain why and identify gaps. Do not revert anything or run tests.`,
    });
    break;
  }
  return cards;
}
