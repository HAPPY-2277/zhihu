/**
 * 服务端 prompt 与版本号（E08：prompt 版本号缺一即缺陷）。
 *
 * 三个动作各一条 system prompt，都要求模型只输出 JSON 对象：
 * - tension 抽五类张力点（只作本地降级的素材，不出站、不落盘）
 * - generate 按三条策略各出一条引子草稿，并指明它指向窗口里的第几段（1 起）
 * - rewrite 只微调措辞，不改事实、不加新信息
 *
 * 硬约束写进 prompt 只是第一道；正文里的剧透判定与锚定校验仍在客户端 deterministic 层
 * （R01：门禁 MUST 实现于 deterministic.ts，MUST NOT 只靠 prompt）。
 */
import type { OutboundPayload } from '../src/shared/types';

export const PROMPT_VERSION = 'hook-p1';

export type HookAction = 'tension' | 'generate' | 'rewrite' | 'oneshot';

export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

const COMMON_RULES = [
  '你是知乎长文阅读陪伴产品「看山伴读」的引子写手，角色是刘看山：北方口音、略皮、不油腻。',
  '你只拿到读者尚未读到的窗口段落，任务是留一个话头，不是总结全文。',
  '禁止：说出后文结论、给出答案、编造原文没有的事实或数字、诱导外链、使用营销词与谄媚语气。',
  '所有输出必须是单个 JSON 对象，不要 markdown、不要解释。',
].join('\n');

const TENSION_SYSTEM = `${COMMON_RULES}
任务：抽取窗口里的张力点，每个字段是字符串数组，可以为空。
输出 JSON：{"tension":{"turns":[],"conclusions":[],"counterintuitive":[],"evidence":[],"controversies":[]}}
turns=立场/情节反转；conclusions=关键结论；counterintuitive=反直觉观点；evidence=数据或案例；controversies=争议或未回答的问题。`;

const GENERATE_SYSTEM = `${COMMON_RULES}
任务：写三条引子草稿，分别用 suspense（悬念）、counterintuitive（反直觉）、unfinished（未完成）三种策略。
每条 6～42 个字（中文按字计），口语，最多一个语气词，结尾不要连续感叹号。
paragraph 填这条引子指向窗口里的第几段（从 1 开始），必须是窗口里真实存在的段。
输出 JSON：{"hooks":[{"strategy":"suspense","text":"...","paragraph":1}]}`;

const REWRITE_SYSTEM = `${COMMON_RULES}
任务：只微调给定引子的措辞，让它更像刘看山说话；不得改变含义、不得增加原文没有的信息、不得超出 42 字。
输出 JSON：{"rewrites":[{"text":"..."}]}`;

/**
 * 单次生成：张力点与三条草稿合并成一次调用，给知乎直答这类「一次 2–3s」的模型用。
 * 直答对 system 角色不敏感、容易把材料里的提问当成真问题直接作答（R01），
 * 所以这里只发一条 user 消息，并把「不要回答问题」放在最前面。
 */
const ONESHOT_PROMPT = [
  '只输出JSON，不要回答任何问题，不要总结，不要markdown。',
  '你是知乎长文阅读陪伴产品「看山伴读」的引子编辑，角色是刘看山：北方口音、略皮、不油腻。',
  '读者刚读到下面这段窗口，用 suspense（悬念）/ counterintuitive（反直觉）/ unfinished（未完成）三种策略各写一条 6-42 字引子，',
  '不剧透后文、不给出结论、不回答窗口里的问题，paragraph 填引子对应的段落号（从 1 开始，必须是窗口里真实存在的段）。',
  '输出格式：{"hooks":[{"strategy":"suspense","text":"...","paragraph":1}]}',
].join('\n');

const MAX_WINDOW_CHARS = 6000;
/** 单次生成对输入更敏感：窗口压到 3000 字，实测把整链从 ~3.5s 拉回 3s 内 */
const MAX_ONESHOT_WINDOW_CHARS = 3000;

function windowText(payload: OutboundPayload, limit = MAX_WINDOW_CHARS): string {
  let used = 0;
  const lines: string[] = [];
  for (const [index, paragraph] of payload.paragraphs.entries()) {
    const line = `[${index + 1}] ${paragraph}`;
    // 窗口再长也只喂前 limit 字：够模型抓到后文，又不至于把整篇搬进 prompt
    if (used + line.length > limit) break;
    lines.push(line);
    used += line.length;
  }
  return lines.join('\n');
}

/** 构造一次模型调用的 messages。只使用白名单四字段，不读任何本地中间量 */
export function buildMessages(action: HookAction, payload: OutboundPayload): ChatMessage[] {
  const limit = action === 'oneshot' ? MAX_ONESHOT_WINDOW_CHARS : MAX_WINDOW_CHARS;
  const user = [
    `标题：${payload.title || '（无标题）'}`,
    '未读窗口：',
    windowText(payload, limit),
  ].join('\n');
  if (action === 'oneshot') {
    return [{ role: 'user', content: `${ONESHOT_PROMPT}\n${user}` }];
  }
  const system =
    action === 'tension' ? TENSION_SYSTEM : action === 'generate' ? GENERATE_SYSTEM : REWRITE_SYSTEM;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** 期望的 JSON 顶层键；模型偶尔会包一层数组，解析时按这个键取 */
export const RESULT_KEY: Record<HookAction, string> = {
  tension: 'tension',
  generate: 'hooks',
  rewrite: 'rewrites',
  oneshot: 'oneshot',
};
