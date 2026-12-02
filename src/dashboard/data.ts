import { aggregateWeek, type WeekAggregate } from '../shared/footprint';
import { createFootprintStore } from '../shared/footprint-store';
import type { FootprintDay } from '../shared/types';
import { chromeLocalArea } from '../shared/storage';
import { buildDemoPayload, DEMO_KEY, parseDemoPayload, type DemoPayload } from './seed';

/** 足迹页的数据入口：真实数据走 chrome.storage，演示数据走独立 key，两者不混（T4-8 / R06） */
export const DASHBOARD_SPAN_DAYS = 7;

export type DataSource = 'real' | 'demo';

export interface DashboardData {
  source: DataSource;
  days: FootprintDay[];
  week: WeekAggregate;
  /** 演示数据是否已灌入（按钮文案与控制） */
  demoAvailable: boolean;
  demoSeededAt: number | null;
  /** 没有 chrome.storage（`npm run dev` 预览）时为 true；此时页面标注「预览」 */
  preview: boolean;
  proxyEndpoint: string | null;
}

async function readDemoAsync(): Promise<DemoPayload | null> {
  const area = chromeLocalArea();
  if (!area) return null;
  try {
    const stored = await area.get(DEMO_KEY);
    return parseDemoPayload(stored[DEMO_KEY]);
  } catch {
    return null;
  }
}

async function readProxyEndpoint(): Promise<string | null> {
  const area = chromeLocalArea();
  if (!area) return null;
  try {
    const stored = await area.get('settings');
    const settings = stored.settings as { proxyEndpoint?: unknown } | undefined;
    const endpoint = settings?.proxyEndpoint;
    return typeof endpoint === 'string' && endpoint.trim() ? endpoint.trim() : null;
  } catch {
    return null;
  }
}

export async function loadDashboardData(source: DataSource, now = Date.now()): Promise<DashboardData> {
  const area = chromeLocalArea();
  const demo = await readDemoAsync();
  const preview = area === null;

  if (!area) {
    // 非扩展环境：只给演示数据，保证 `npm run dev` 能看版式，但页面必须标「预览」
    const payload = buildDemoPayload(now);
    return {
      source: 'demo',
      days: payload.days,
      week: aggregateWeek(payload.days, now, DASHBOARD_SPAN_DAYS),
      demoAvailable: true,
      demoSeededAt: payload.seededAt,
      preview: true,
      proxyEndpoint: null,
    };
  }

  if (source === 'demo') {
    const payload = demo ?? buildDemoPayload(now);
    return {
      source: 'demo',
      days: payload.days,
      week: aggregateWeek(payload.days, now, DASHBOARD_SPAN_DAYS),
      demoAvailable: demo !== null,
      demoSeededAt: demo?.seededAt ?? null,
      preview,
      proxyEndpoint: await readProxyEndpoint(),
    };
  }

  const store = createFootprintStore({ area, now: () => now });
  const days = await store.loadDays(DASHBOARD_SPAN_DAYS);
  return {
    source: 'real',
    days,
    week: aggregateWeek(days, now, DASHBOARD_SPAN_DAYS),
    demoAvailable: demo !== null,
    demoSeededAt: demo?.seededAt ?? null,
    preview,
    proxyEndpoint: await readProxyEndpoint(),
  };
}

/** 灌入演示数据：只写 demo key，真实 `footprints:*` 一个字节都不动 */
export async function seedDemo(now = Date.now()): Promise<DemoPayload> {
  const area = chromeLocalArea();
  const payload = buildDemoPayload(now);
  if (!area) return payload;
  await area.set({ [DEMO_KEY]: payload });
  return payload;
}

export async function clearDemo(): Promise<void> {
  const area = chromeLocalArea();
  if (!area) return;
  try {
    await area.remove(DEMO_KEY);
  } catch {
    // 清不掉就留着，页面上的「演示数据」标识会继续显示，不会误当真实数据
  }
}

interface BytesApi {
  getBytesInUse?(keys: string | string[] | null): Promise<number>;
}

function storageLocal(): (LocalAreaLike & BytesApi) | null {
  const chromeApi = (globalThis as { chrome?: { storage?: { local?: LocalAreaLike & BytesApi } } }).chrome;
  return chromeApi?.storage?.local ?? null;
}

interface LocalAreaLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

/** 当前扩展存储占用（字节）。5-8 的「清空后归零」用这个判定，不信页面自己的计数 */
export async function bytesInUse(): Promise<number> {
  const area = storageLocal();
  if (!area?.getBytesInUse) return 0;
  try {
    return await area.getBytesInUse(null);
  } catch {
    return 0;
  }
}

/**
 * 清空全部本地数据（T5-6）：足迹、演示数据、引子缓存、限流状态、设置一次清掉。
 * 先取 key 列表再 remove，而不是 clear()——remove 走的还是我们的封装，失败语义一致，
 * 也便于把「清掉了几个 key」写进取证。
 */
export async function clearAllLocalData(): Promise<{ removed: number; bytes: number }> {
  const area = storageLocal();
  if (!area) return { removed: 0, bytes: 0 };
  let removed = 0;
  try {
    const all = await area.get(null);
    const keys = Object.keys(all);
    if (keys.length > 0) await area.remove(keys);
    removed = keys.length;
  } catch {
    return { removed: -1, bytes: await bytesInUse() };
  }
  return { removed, bytes: await bytesInUse() };
}
