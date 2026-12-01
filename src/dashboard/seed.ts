import { dayKeyOf } from '../shared/footprint';
import type { FootprintDay, FootprintSession } from '../shared/types';

/**
 * 演示足迹（T4-8）。
 *
 * 单独占 `demo:footprints` 一个 key，不写 `footprints:*`：种子数据 MUST NOT 覆盖真实足迹，
 * 否则评委看到的「演示」和用户自己的记录混在一起，R06 的标注也就失去意义。
 * 数据由固定种子生成，同一台机器每次灌入完全一致，便于截图与复现。
 */

export const DEMO_KEY = 'demo:footprints';
export const DEMO_KIND = 'zhpet-demo-footprints';
export const DEMO_DAYS = 7;

export interface DemoPayload {
  kind: typeof DEMO_KIND;
  seededAt: number;
  days: FootprintDay[];
}

interface SeedArticle {
  title: string;
  section: string;
  paragraphs: number;
}

const ARTICLES: readonly SeedArticle[] = [
  { title: '大模型推理成本是怎么降下来的', section: '科技', paragraphs: 34 },
  { title: '为什么我们总在深夜做决定', section: '心理学', paragraphs: 26 },
  { title: '一个前端工程师的三年复盘', section: '职场', paragraphs: 30 },
  { title: '宋朝的城市生活有多热闹', section: '历史', paragraphs: 42 },
  { title: '把出租屋住成家的十个细节', section: '生活方式', paragraphs: 22 },
  { title: '向量数据库到底解决了什么问题', section: '科技', paragraphs: 28 },
  { title: '延迟满足被误读了吗', section: '心理学', paragraphs: 24 },
  { title: '面试官真正想听的是什么', section: '职场', paragraphs: 20 },
  { title: '从驿站到电报：消息如何跑赢马', section: '历史', paragraphs: 36 },
  { title: '一个人做饭的最小闭环', section: '生活方式', paragraphs: 18 },
  { title: '浏览器渲染管线的一次拆解', section: '科技', paragraphs: 32 },
  { title: '亲密关系里的沉默成本', section: '心理学', paragraphs: 25 },
];

/** mulberry32：小、快、确定性；只用于生成演示数据，不参与产品逻辑 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function contentIdOf(seed: number): string {
  // 与真实 contentId 同为 16 位小写 hex，渲染层不必区分来源
  let value = seed >>> 0;
  let hex = '';
  for (let i = 0; i < 4; i += 1) {
    value = Math.imul(value ^ (value >>> 13), 0x5bd1e995) >>> 0;
    hex += value.toString(16).padStart(8, '0');
  }
  return hex.slice(0, 16);
}

/**
 * 生成最近 7 天的演示会话。每天 3–5 篇，停留 4–38 分钟，进度 0.15–1。
 * 故意留几篇低进度：画像里的「只亮了 20%」要有真实来源，不能只靠文案编。
 */
export function createDemoDays(now: number): FootprintDay[] {
  const random = createRandom(20261203);
  const days: FootprintDay[] = [];

  for (let offset = DEMO_DAYS - 1; offset >= 0; offset -= 1) {
    const base = new Date(now);
    base.setHours(0, 0, 0, 0);
    base.setDate(base.getDate() - offset);
    const date = dayKeyOf(base.getTime());

    const count = 3 + Math.floor(random() * 3);
    const sessions: FootprintSession[] = [];
    for (let index = 0; index < count; index += 1) {
      const article = ARTICLES[Math.floor(random() * ARTICLES.length)];
      if (!article) continue;
      const hour = 8 + Math.floor(random() * 15);
      const minute = Math.floor(random() * 60);
      const startTs = base.getTime() + hour * 3_600_000 + minute * 60_000;
      const dwellMs = Math.round((4 + random() * 34) * 60_000);
      const maxProgress = Math.min(1, 0.15 + random() * 0.9);
      sessions.push({
        contentId: contentIdOf(startTs + index * 977),
        title: article.title,
        section: article.section,
        startTs,
        endTs: startTs + dwellMs,
        maxProgress: Math.round(maxProgress * 100) / 100,
        dwellMs,
        paragraphsRead: Math.max(1, Math.round(article.paragraphs * maxProgress)),
      });
    }
    sessions.sort((a, b) => a.startTs - b.startTs);
    days.push({ date, sessions });
  }

  return days;
}

export function buildDemoPayload(now: number): DemoPayload {
  return { kind: DEMO_KIND, seededAt: now, days: createDemoDays(now) };
}

function isSession(value: unknown): value is FootprintSession {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.contentId === 'string' &&
    typeof v.title === 'string' &&
    typeof v.section === 'string' &&
    typeof v.startTs === 'number' &&
    typeof v.endTs === 'number' &&
    typeof v.maxProgress === 'number' &&
    typeof v.dwellMs === 'number' &&
    typeof v.paragraphsRead === 'number'
  );
}

/** 读盘值必须验 kind：别的扩展/旧版本写进同名 key 的东西不能当演示数据渲染 */
export function parseDemoPayload(raw: unknown): DemoPayload | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  if (v.kind !== DEMO_KIND || !Array.isArray(v.days)) return null;
  const days: FootprintDay[] = [];
  for (const item of v.days) {
    if (typeof item !== 'object' || item === null) continue;
    const day = item as Record<string, unknown>;
    if (typeof day.date !== 'string' || !Array.isArray(day.sessions)) continue;
    days.push({ date: day.date, sessions: day.sessions.filter(isSession) });
  }
  if (days.length === 0) return null;
  return {
    kind: DEMO_KIND,
    seededAt: typeof v.seededAt === 'number' ? v.seededAt : 0,
    days: days.sort((a, b) => a.date.localeCompare(b.date)),
  };
}
