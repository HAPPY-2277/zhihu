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
