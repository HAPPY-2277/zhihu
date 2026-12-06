import { describe, expect, it } from 'vitest';
import worker from '../../server/worker.ts';

describe('worker 路由分发', () => {
  it('根路径返回作品落地页', async () => {
    const response = await worker.fetch(new Request('https://demo.example.com/'), {});
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();
    expect(html).toContain('看山伴读');
    expect(html).toContain('/api/oauth/start');
  });

  it('OAuth 状态走 OAuth handler，不被 hook handler 404 掉', async () => {
    const response = await worker.fetch(new Request('https://demo.example.com/api/oauth/status'), {});
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.configured).toBe(false);
  });

  it('未知路径仍是 404，不误伤 /hook', async () => {
    const response = await worker.fetch(new Request('https://demo.example.com/nope'), {});
    expect(response.status).toBe(404);
  });

  it('落地页不接受非 GET', async () => {
    const response = await worker.fetch(new Request('https://demo.example.com/', { method: 'POST' }), {});
    expect(response.status).toBe(405);
  });
});
