import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // B 的单测在 P1 中段才落盘；空跑不阻塞 T1-1 的脚本验收，覆盖率门禁仍由 test:coverage 把关。
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      include: [
        'src/shared/**/*.ts',
        'src/shared/footprint.ts',
        'src/shared/footprint-store.ts',
        'src/content/selectors.ts',
        'src/content/intent.ts',
        'src/content/hook.ts',
        'src/content/hook-cache.ts',
        'src/content/limits.ts',
        'src/content/session-tracker.ts',
        'src/content/hook-provider.ts',
        'src/content/pet/bubble.ts',
        'src/content/pet/actions.ts',
        'src/content/reader.ts',
        'src/content/pet/machine.ts',
        'src/content/leave-guard.ts',
        'src/content/leave-watch.ts',
        'src/content/leave-intent.ts',
        'src/background/proxy.ts',
        'src/background/neighbors.ts',
        'src/dashboard/format.ts',
        'src/dashboard/interpret.ts',
        'src/dashboard/seed.ts',
        'src/dashboard/scene/layout.ts',
      ],
      thresholds: {
        lines: 90,
        functions: 90,
        statements: 90,
        branches: 85,
      },
    },
  },
});
