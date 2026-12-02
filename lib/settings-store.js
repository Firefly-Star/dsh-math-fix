/**
 * 设置存储：插件设置页（`plugins.row.config`）里的开关由这里持久化。
 *
 * DSH 的设置文档只给内置 profile 行开命名空间，第三方 bundle 的 Config schema
 * 不保证进设置界面 —— dsh-notify 用的也是同一套路子，这里照抄结构：
 *
 *   GET  /dsh-math-fix/settings   → { settings: {...}, defaults: {...} }
 *   POST /dsh-math-fix/settings   → 合并 { enabled: boolean } / { reset: true }
 *
 * 文件落在 `$DSH_HOME/storages/dsh-math-fix-settings.json`，原子写入。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SETTING_KEYS = Object.freeze(['enabled']);

export const SETTING_DEFAULTS = Object.freeze({
  /** 是否接管"跨行 $$ 吞段落"的渲染修复。 */
  enabled: true,
});

/** @param {string} [home] */
export function settingsPath(home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  return path.join(home, 'storages', 'dsh-math-fix-settings.json');
}

/** 只挑已知的布尔项，其余一律忽略。 */
export function pickSettings(value) {
  const out = {};
  if (value === null || typeof value !== 'object') return out;
  for (const key of SETTING_KEYS) {
    if (typeof value[key] === 'boolean') out[key] = value[key];
  }
  return out;
}

export class SettingsStore {
  /**
   * @param {object} config - 解析后的插件配置；会被就地更新
   * @param {string} [file]
   */
  constructor(config, file = settingsPath()) {
    this.config = config;
    this.file = file;
    // profile 里的 config 是基线，持久化文件只覆盖它。
    this.defaults = { ...SETTING_DEFAULTS, ...pickSettings(config) };
    this.values = { ...this.defaults };
    this.load();
    this.apply();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.values = { ...this.defaults, ...pickSettings(parsed) };
    } catch {
      this.values = { ...this.defaults };
    }
  }

  /** 把值写回调用方持有的 config 对象。 */
  apply() {
    for (const key of SETTING_KEYS) this.config[key] = this.values[key];
  }

  get() {
    return { ...this.values };
  }

  /**
   * 合并补丁并落盘；`{ reset: true }` 恢复默认。
   * @param {object} patch
   * @returns {object} 新的设置
   */
  update(patch) {
    const next = patch?.reset === true
      ? { ...this.defaults }
      : { ...this.values, ...pickSettings(patch) };
    this.values = next;
    this.apply();
    this.save();
    return this.get();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(this.values, null, 2)}\n`, 'utf8');
      fs.renameSync(temp, this.file);
    } catch {
      // 只读部署：本次进程内保留内存值。
    }
  }
}

/**
 * 在 Web 服务器上注册设置路由（没有 Web carrier 时静默跳过）。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {SettingsStore} store
 * @returns {{dispose:() => void}}
 */
export function registerSettingsRoute(ctx, store) {
  const route = {
    kind: 'exact',
    path: '/dsh-math-fix/settings',
    handler: (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      if (req.method === 'GET') {
        res.end(JSON.stringify({ settings: store.get(), defaults: store.defaults }));
        return;
      }
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end(JSON.stringify({ error: 'method not allowed' }));
        return;
      }

      let body = '';
      let tooLarge = false;
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 65_536) {
          tooLarge = true;
          req.destroy();
        }
      });
      req.on('end', () => {
        if (tooLarge) return;
        let patch = {};
        try {
          patch = body === '' ? {} : JSON.parse(body);
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'invalid json' }));
          return;
        }
        const settings = store.update(patch);
        res.end(JSON.stringify({ settings }));
      });
    },
  };

  const registerOn = (server) => {
    if (server === undefined || typeof server.register !== 'function') return () => {};
    return server.register(route);
  };

  // apply 的时候 Web carrier 可能还没组合完成：ctx.get 会拿到 undefined，
  // 必须用 ctx.inject 等它出现，否则路由会静默地永远不存在。
  const current = ctx.get?.('webServer');
  if (current !== undefined) {
    return { dispose: registerOn(current) };
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (child) => {
      child.effect(() => registerOn(child.webServer), 'dsh-math-fix: settings route');
    });
  }
  return { dispose() {} };
}
