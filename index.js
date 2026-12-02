/**
 * Host half of dsh-math-fix.
 *
 * 修复发生在浏览器里（客户端 Markdown 管线 + DOM 重放），Host 这边只做一件事：
 * 给插件设置页提供可持久化的开关，让"关掉修复"能跨刷新、跨窗口保持。
 *
 *   GET  /dsh-math-fix/settings
 *   POST /dsh-math-fix/settings   { enabled: boolean } | { reset: true }
 *
 * 设置页本身在 client.js 里注册到 `plugins.row.config`（插件详情的配置区）。
 */

import { SettingsStore, registerSettingsRoute } from './lib/settings-store.js';

export const name = 'dsh-math-fix';

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const store = new SettingsStore(config);
  const route = registerSettingsRoute(ctx, store);
  ctx.effect(() => () => route.dispose(), 'dsh-math-fix: settings route');
  ctx.logger?.info?.(`dsh-math-fix: enabled=${store.get().enabled}`);
}
