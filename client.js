/**
 * dsh-math-fix — Client half.
 *
 * 背景：DSH 的块级公式只认"两端 $$ 在同一行"（内部构造名就叫
 * sameLineDollarMathFlow）。如果模型把 $$...$$ 折成两行，闭合的 $$ 不再被当成
 * 闭合符，公式一路吞到消息末尾，KaTeX 解析失败，渲染器就把整段源码原样染红
 * （#cc0000，title 里是 ParseError）。
 *
 * 本插件不碰解析器 —— 它在渲染完成后做一次"事后重放"：
 *   1) 找到 .katex-error（它的 textContent 恰好就是被吞掉的那段原始 Markdown）
 *   2) 用第一个 "$$" 把它切成【公式体】+【消息剩余部分】
 *   3) 公式体改写成 \[ ... \]（这个形式 DSH 支持跨行），和剩余部分拼回去
 *   4) 用 DSH 自己的 MarkdownText 重新渲染，盖在红块的位置上
 *
 * 因为复用的是同一个渲染器，标题、表格、行内公式、代码块、脚注全都跟原生一致。
 *
 * 开关在"插件 → dsh-math-fix → 配置"里（`plugins.row.config` 槽位），
 * 值存在 Host 侧的 $DSH_HOME/storages/dsh-math-fix-settings.json。
 */

window.__ModuleLoader__.load({
	id: 'dsh-math-fix',
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		const React = require('react');
		const h = React.createElement;

		const NS = 'dsh-math-fix';
		const ENDPOINT = '/dsh-math-fix/settings';
		// bundle patch 的 insert 行是 `id: dsh-math-fix, name: dsh-math-fix`，
		// 插件清单里上报成 `include:` 形式；两种历史写法都认。
		const CONFIG_KEYS = ['dsh-math-fix#include:dsh-math-fix', 'dsh-math-fix#dsh-math-fix'];

		const ATTR_ANCHOR = 'data-dmf-anchor';
		const ATTR_HOST = 'data-dmf-host';
		const ATTR_HIDDEN = 'data-dmf-hidden';
		const ERROR_SEL = 'span.katex-error';

		const zh = {
			summary: '跨行 $$ 公式被吞成红字时，用原生渲染器重新渲染',
			hint: '只影响显示，不改会话记录，也不改模型输出。',
			'field.enabled': '启用公式渲染修复',
			'desc.enabled': '关掉后红块恢复原样（原始 LaTeX 源码）',
			loading: '读取设置…',
			saving: '保存中…',
			saved: '已保存',
			unavailable: '读不到设置，检查 dsh-math-fix 是否在运行。',
			reset: '恢复默认',
		};

		const en = {
			summary: 'Re-render display math that wrapped across lines instead of showing a red KaTeX error',
			hint: 'Display only — session records and model output are untouched.',
			'field.enabled': 'Enable math rendering repair',
			'desc.enabled': 'When off, the raw LaTeX source stays visible',
			loading: 'Reading settings…',
			saving: 'Saving…',
			saved: 'Saved',
			unavailable: 'Could not read settings; is dsh-math-fix running?',
			reset: 'Reset to defaults',
		};

		const CSS = [
			// 被替换掉的原节点：保留在 DOM 里（React 还认得它），只是不显示
			`[${ATTR_HIDDEN}]{display:none !important;}`,
			// 重放容器：参与父级布局，自己不再套一层盒模型
			`[${ATTR_HOST}]{display:contents;}`,
			// 设置卡片
			'.dmf-settings{padding:4px 0 10px;color:var(--dsw-alias-label-primary);font:inherit;}',
			'.dmf-settings-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0 0 10px;}',
			'.dmf-settings-row{display:flex;align-items:center;justify-content:space-between;gap:16px;',
			'padding:9px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);cursor:pointer;}',
			'.dmf-settings-row:last-of-type{border-bottom:0;}',
			'.dmf-settings-label{display:flex;flex-direction:column;gap:2px;min-width:0;}',
			'.dmf-settings-title{font-size:13px;line-height:20px;}',
			'.dmf-settings-desc{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;}',
			'.dmf-settings-row input{width:16px;height:16px;accent-color:var(--dsw-alias-state-business-primary);',
			'flex:none;cursor:pointer;}',
			'.dmf-settings-footer{display:flex;align-items:center;gap:10px;margin-top:10px;}',
			'.dmf-settings-status{color:var(--dsw-alias-label-tertiary);font-size:12px;}',
			'.dmf-settings-reset{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);',
			'background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;',
			'padding:4px 10px;cursor:pointer;}',
			'.dmf-settings-reset:hover{background:var(--dsw-alias-interactive-bg-hover);}',
		].join('');

		/* ────────────────────────── 纯逻辑 ────────────────────────── */

		/**
		 * 把"被吞掉的公式源码"还原成可渲染的 Markdown。
		 *
		 * 源码形如：
		 *   P_3=\frac{...}\begin{pmatrix}...\end{pmatrix},\qquad\n P_1=...\end{pmatrix}.$$ 验证：...
		 * 第一个 "$$" 就是原本想闭合它的那个定界符；它后面是整条消息的余下部分。
		 *
		 * 只认"跨行块"这一种形态，宁可放过不可错杀：
		 *   - 公式体里必须真的有过换行（单行公式报错是它自己写错了，不是吞段落）；
		 *   - 闭合的 $$ 必须在行尾（后面紧跟换行或到头）。
		 * 这两条能把"价格是 100，另一个 $$200 块"这类纯文本误伤挡在外面。
		 *
		 * @param src - .katex-error 的 textContent
		 * @returns 还原后的 Markdown；不是"吞段落"形态时返回 null（保持原样）
		 */
		function repairSource(src) {
			if (typeof src !== 'string' || src === '') return null;
			// 正常情况定界符已被吃掉；万一它还在开头（不同版本行为不同），先摘掉，
			// 免得把第一个 $$ 当成闭合符。
			const body = src.startsWith('$$') ? src.slice(2) : src;
			const close = body.indexOf('$$');
			// 没有多余的 $$：说明这条公式本身就写错了，不是"吞段落"那种情况，不动它
			if (close < 0) return null;

			const rawFormula = body.slice(0, close);
			// 闭合符必须在行尾（允许行尾空格/制表符）→ 否则大概率不是定界符
			let after = close + 2;
			while (after < body.length && (body[after] === ' ' || body[after] === '\t')) after += 1;
			if (after < body.length && body[after] !== '\n' && body[after] !== '\r') return null;

			// 跨行是这毛病的本质特征，但"哪一半跨行"取决于解析器把第一行当成正文还是
			// meta：两种形态都见过，所以公式体与尾巴只要有一处换行就算数。
			// 单行内容（"价格是 100，另一个 $$200 块"）两边都没有换行，被挡在外面。
			const rest = body.slice(close + 2).replace(/^\s+/, '');
			if (!rawFormula.includes('\n') && !rest.includes('\n')) return null;

			const formula = rawFormula.trim();
			if (formula === '') return null;
			// \[ ... \] 是 DSH 支持跨行的块级公式写法
			const head = '\\[\n' + formula + '\n\\]';
			return rest === '' ? head : head + '\n\n' + rest;
		}

		/**
		 * 取红块所在块级元素里、红块之前的文本：形如"用 Sylvester 展开：$$…"的
		 * 段落会连着正文一起被隐藏，这里把前置文字补回去。
		 * @param span - .katex-error
		 * @param anchor - <p> 或 span 自身
		 * @returns 前置纯文本（可能为空串）
		 */
		function leadingText(span, anchor) {
			if (anchor === span) return '';
			let out = '';
			for (const node of anchor.childNodes) {
				if (node === span) break;
				if (node.nodeType === 1 && node.contains(span)) break;
				out += node.textContent ?? '';
			}
			return out.trim();
		}

		/* ────────────────────────── 修复引擎 ────────────────────────── */

		/**
		 * @param ctx - client cordis context
		 * @param deps - { createRoot, MarkdownText, labels }
		 * @returns {object} 控制器
		 */
		function createEngine(ctx, deps) {
			const { createRoot, MarkdownText, labels } = deps;

			let enabled = true;
			let disposed = false;
			let queued = false;
			const hosts = new Set();

			/* ── 单个红块的修复 ── */

			function repairOne(span) {
				const src = span.textContent ?? '';

				// 公式节点可能包在 <p> 里，也可能是消息容器的直接子节点
				const parent = span.parentElement;
				const anchor = parent !== null && parent.tagName === 'P' ? parent : span;

				const prefix = leadingText(span, anchor);
				const repaired = repairSource(src);
				if (repaired === null) {
					// 记下当时的源码：流式输出会让它变长，变了再重试（见 scan）
					anchor.setAttribute(ATTR_ANCHOR, 'skip');
					anchor.dataset.dmfSkipSrc = src;
					return;
				}
				const text = prefix === '' ? repaired : prefix + '\n\n' + repaired;

				// 同一条消息被 React 重渲染后，旧的重放节点可能还挂着 —— 复用，别叠罗汉
				const container = anchor.parentElement;
				if (container !== null) {
					for (const existing of container.children) {
						if (existing.hasAttribute(ATTR_HOST) && existing.dataset.dmfText === text) {
							anchor.setAttribute(ATTR_ANCHOR, '1');
							anchor.setAttribute(ATTR_HIDDEN, '');
							anchor.dataset.dmfSrc = src;
							anchor.__dmfHost = existing;
							existing.__dmfAnchor = anchor;
							return;
						}
					}
				}

				const host = document.createElement('div');
				host.setAttribute(ATTR_HOST, '');
				host.dataset.dmfText = text;
				host.__dmfAnchor = anchor;

				const root = createRoot(host);
				host.__dmfRoot = root;
				try {
					root.render(h(MarkdownText, { text, labels }));
				} catch (error) {
					console.warn(`[${NS}] markdown replay failed`, error);
					return;
				}

				anchor.setAttribute(ATTR_ANCHOR, '1');
				anchor.setAttribute(ATTR_HIDDEN, '');
				anchor.dataset.dmfSrc = src;
				anchor.__dmfHost = host;
				anchor.after(host);
				hosts.add(host);

				// 回退闸门：重放出来的内容里若还带 KaTeX 错误，说明这次切分是错的
				// （把非公式内容当成公式了）—— 立刻还原，别用"另一种红字"换掉原来的红字。
				// 注意：KaTeX 在 throwOnError:false 下不抛异常，而是把出错的片段染成
				// errorColor 内嵌进公式里（MathML 上是 mathcolor 属性），两种形态都要认。
				setTimeout(() => {
					if (!host.isConnected) return;
					if (host.querySelector('.katex-error, [mathcolor="#cc0000"]') === null) return;
					try {
						host.__dmfRoot?.unmount();
					} catch {
						/* 已经卸载过 */
					}
					host.remove();
					hosts.delete(host);
					anchor.removeAttribute(ATTR_ANCHOR);
					anchor.removeAttribute(ATTR_HIDDEN);
					anchor.setAttribute(ATTR_ANCHOR, 'skip');
					anchor.dataset.dmfSkipSrc = src;
					delete anchor.dataset.dmfSrc;
					delete anchor.__dmfHost;
				}, 80);
			}

			/* ── 流式输出：源码变长了就把旧重放撤掉，等下一轮重做 ── */

			function refreshStale() {
				for (const anchor of document.querySelectorAll(`[${ATTR_ANCHOR}]`)) {
					if (anchor.getAttribute(ATTR_ANCHOR) === 'skip') continue;
					if (anchor.dataset.dmfSrc === (anchor.textContent ?? '')) continue;
					const host = anchor.__dmfHost;
					if (host !== undefined) {
						try {
							host.__dmfRoot?.unmount();
						} catch {
							/* 已经卸载过 */
						}
						host.remove();
						hosts.delete(host);
					}
					anchor.removeAttribute(ATTR_ANCHOR);
					anchor.removeAttribute(ATTR_HIDDEN);
					delete anchor.dataset.dmfSrc;
					delete anchor.__dmfHost;
				}
			}

			/* ── 清理：React 重渲染后原节点没了，重放节点也一起撤 ── */

			function sweep() {
				for (const host of document.querySelectorAll(`[${ATTR_HOST}]`)) {
					const anchor = host.__dmfAnchor;
					if (anchor === undefined || !anchor.isConnected) {
						try {
							host.__dmfRoot?.unmount();
						} catch {
							/* 已经卸载过 */
						}
						host.remove();
						hosts.delete(host);
					}
				}
			}

			function scan() {
				// 一次扫描就是一次全量清扫，防抖标志在这里归零：后台节流时定时器可能
				// 很久才触发，标志若一直挂着，后续变更就再也不排期了。
				queued = false;
				if (disposed || !enabled) return;
				refreshStale();
				sweep();
				for (const span of document.querySelectorAll(ERROR_SEL)) {
					// 自己重放出来的错误绝不二次修复（否则可能无限套娃）
					if (span.closest(`[${ATTR_HOST}]`) !== null) continue;

					const parent = span.parentElement;
					const anchor = parent !== null && parent.tagName === 'P' ? parent : span;
					const mark = anchor.getAttribute(ATTR_ANCHOR);
					if (mark === 'skip') {
						// 流式输出会继续往这个节点里写；源码变了就重新判断一次
						if (anchor.dataset.dmfSkipSrc === (span.textContent ?? '')) continue;
						anchor.removeAttribute(ATTR_ANCHOR);
						delete anchor.dataset.dmfSkipSrc;
					} else if (mark !== null) {
						continue;
					}

					try {
						repairOne(span);
					} catch (error) {
						console.warn(`[${NS}] repair failed`, error);
					}
				}
			}

			function schedule() {
				if (queued || disposed) return;
				queued = true;
				// 只用 setTimeout：后台标签页里 requestAnimationFrame 会被暂停。
				setTimeout(() => {
					queued = false;
					scan();
				}, 16);
			}

			function restore() {
				for (const host of document.querySelectorAll(`[${ATTR_HOST}]`)) {
					try {
						host.__dmfRoot?.unmount();
					} catch {
						/* 已经卸载过 */
					}
					host.remove();
				}
				hosts.clear();
				for (const node of document.querySelectorAll(`[${ATTR_ANCHOR}]`)) {
					node.removeAttribute(ATTR_ANCHOR);
					node.removeAttribute(ATTR_HIDDEN);
					delete node.dataset.dmfSrc;
					delete node.__dmfHost;
				}
			}

			const observer = new MutationObserver(schedule);
			observer.observe(document.body, {
				subtree: true,
				childList: true,
				characterData: true
			});

			const engine = {
				scan,
				restore,
				getEnabled: () => enabled,
				setEnabled(value) {
					const next = value !== false;
					if (next === enabled) return;
					enabled = next;
					if (enabled) scan();
					else restore();
				},
				dispose() {
					disposed = true;
					observer.disconnect();
					restore();
				},
				state: () => ({ enabled, disposed, queued, hosts: hosts.size })
			};

			/* 调试入口：window.__dshMathFix.scan() / .state() / .setEnabled(boolean) */
			window.__dshMathFix = engine;
			return engine;
		}

		/* ────────────────────────── 设置持久化 ────────────────────────── */

		function readSettings() {
			return fetch(ENDPOINT, { credentials: 'same-origin' }).then((response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				return response.json();
			});
		}

		function writeSettings(patch) {
			return fetch(ENDPOINT, {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(patch)
			}).then(async (response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				return response.json();
			});
		}

		/* ────────────────────────── 设置卡片 ────────────────────────── */

		function SettingsCard(props) {
			const t = props.t;
			const [enabled, setEnabled] = React.useState(null);
			const [error, setError] = React.useState('');
			const [busy, setBusy] = React.useState(false);
			const [status, setStatus] = React.useState('');

			React.useEffect(() => {
				let live = true;
				readSettings().then((value) => {
					if (!live) return;
					setEnabled(value.settings?.enabled !== false);
					window.__dshMathFix?.setEnabled(value.settings?.enabled !== false);
				}).catch(() => {
					if (live) setError(t('unavailable'));
				});
				return () => { live = false; };
			}, []);

			if (props.view === 'summary') return t('summary');
			if (error !== '') return h('p', { className: 'dmf-settings-hint' }, error);
			if (enabled === null) return h('p', { className: 'dmf-settings-hint' }, t('loading'));

			const save = (patch, next) => {
				setBusy(true);
				setStatus(t('saving'));
				writeSettings(patch).then((response) => {
					const value = response.settings?.enabled !== false;
					setEnabled(value);
					window.__dshMathFix?.setEnabled(value);
					setStatus(t('saved'));
					setBusy(false);
				}).catch(() => {
					setEnabled(next);
					window.__dshMathFix?.setEnabled(next);
					setStatus(t('unavailable'));
					setBusy(false);
				});
			};

			const toggle = () => {
				const next = !enabled;
				setEnabled(next);
				window.__dshMathFix?.setEnabled(next);   // 先本地生效，再落盘
				save({ enabled: next }, enabled);
			};

			const reset = () => save({ reset: true }, enabled);

			return h('div', { className: 'dmf-settings' }, [
				h('p', { className: 'dmf-settings-hint', key: 'hint' }, t('hint')),
				h('label', { className: 'dmf-settings-row', key: 'enabled' }, [
					h('span', { className: 'dmf-settings-label' }, [
						h('span', { className: 'dmf-settings-title', key: 'title' }, t('field.enabled')),
						h('span', { className: 'dmf-settings-desc', key: 'desc' }, t('desc.enabled'))
					]),
					h('input', {
						type: 'checkbox',
						checked: enabled,
						disabled: busy,
						onChange: toggle
					})
				]),
				h('div', { className: 'dmf-settings-footer', key: 'footer' }, [
					h('button', {
						type: 'button',
						className: 'dmf-settings-reset',
						disabled: busy,
						onClick: reset,
						key: 'reset'
					}, t('reset')),
					status === '' ? null : h('span', { className: 'dmf-settings-status', key: 'status' }, status)
				])
			]);
		}

		/* ────────────────────────── 安装 ────────────────────────── */

		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${NS}: dictionary`);

			if (typeof document !== 'undefined' && document.head !== null) {
				const style = document.createElement('style');
				style.dataset.plugin = NS;
				style.textContent = CSS;
				document.head.appendChild(style);
				ctx.effect(() => () => style.remove(), `${NS}: styles`);
			}

			/* 复用 chat 命名空间的文案，让重放出来的代码块 / 脚注与原生一致 */
			const tr = (key, fallback) => {
				try {
					const value = ctx.locale.bind('chat')(key);
					return typeof value === 'string' && value !== '' ? value : fallback;
				} catch {
					return fallback;
				}
			};

			const labels = {
				code: {
					copyLabel: tr('copy', '复制'),
					copiedLabel: tr('copied', '已复制'),
					toolbarLabels: {
						codeLabel: tr('codeBlock.title', '代码'),
						wrapLabel: tr('codeBlock.wrap', '自动换行'),
						unwrapLabel: tr('codeBlock.unwrap', '取消换行')
					}
				},
				footnotes: tr('markdown.footnotes', '脚注')
			};

			let engine = null;
			try {
				const { createRoot } = require('react-dom/client');
				const MarkdownText = require('@deepseek-ai/dsh-client-ui-primitives').MarkdownText;
				if (typeof createRoot !== 'function' || MarkdownText === undefined) {
					throw new Error('MarkdownText / createRoot missing');
				}
				ctx.effect(
					() => {
						engine = createEngine(ctx, { createRoot, MarkdownText, labels });
						return () => engine?.dispose();
					},
					`${NS}: repair engine`
				);
			} catch (error) {
				console.warn(`[${NS}] shared modules unavailable, plugin stays off`, error);
			}

			/* 启动时读一次持久化开关；窗口重新聚焦时再同步一次（别的窗口可能改过） */
			const sync = () => {
				readSettings().then((value) => {
					window.__dshMathFix?.setEnabled(value.settings?.enabled !== false);
				}).catch(() => { /* Host 路由没起来时保持默认开 */ });
			};
			sync();
			const onFocus = () => sync();
			window.addEventListener('focus', onFocus);
			ctx.effect(() => () => window.removeEventListener('focus', onFocus), `${NS}: focus sync`);

			/* 设置页：插件详情里的配置区（与 dsh-notify 同一槽位） */
			ctx.effect(() => ctx.slots.inject('plugins.row.config', () => {
				const disposers = CONFIG_KEYS.map((key) => ctx.slots.register({
					name: 'plugins.row.config',
					key,
					locale: NS,
					inject: () => ({ t })
				}, SettingsCard));
				return () => {
					for (const dispose of disposers) dispose();
				};
			}), `${NS}: settings page`);
		}

		exports.apply = apply;
		exports.inject = ['slots', 'locale'];
		return module.exports;
	}
});
