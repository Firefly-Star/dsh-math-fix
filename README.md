# dsh-math-fix

修 DSH 网页端一个具体的渲染坑：**跨行的 `$$...$$` 块会把整条消息吞成一片红字**。

## 症状

回答里出现一大段红色等宽字，内容是原样的 LaTeX 源码（能看到 `$$`、`**要点**`、`###`、
`|` 表格这些 Markdown 记号），鼠标悬停能看到 `KaTeX parse error: ...`。

## 原因

DSH 的块级公式只认**两端 `$$` 在同一行**（内部构造名 `sameLineDollarMathFlow`）。
模型如果把 `$$...$$` 折成两行：

```
$$P_3=\begin{pmatrix}...\end{pmatrix},\qquad
P_1=\begin{pmatrix}...\end{pmatrix}.$$
```

闭合的 `$$` 就不再被当成闭合符，这个公式节点一路吞到消息末尾，KaTeX 解析失败，
渲染器降级成"把源码原样染红"（`#cc0000`，`title` 里是 ParseError）。

## 这个插件做什么

不碰解析器，只在渲染完成后做一次**事后重放**：

1. 找到 `span.katex-error`（它的 `textContent` 恰好就是被吞掉的那段原始 Markdown）；
2. 用其中第一个 `$$` 切成【公式体】+【消息剩余部分】；
3. 公式体改写成 `\[ ... \]`（DSH 的反斜杠块级公式**支持**跨行），和剩余部分拼回去；
4. 用 DSH 自己的 `MarkdownText`（来自 `@deepseek-ai/dsh-client-ui-primitives`）
   重新渲染，盖在红块的位置上。

因为复用的是同一个渲染器，标题、表格、列表、行内公式、代码块、脚注的表现与原生完全一致，
不会出现"修好了公式但排版走样"。

## 开关

在 **插件 → dsh-math-fix → 配置** 里有一个「启用公式渲染修复」开关（与 `dsh-notify`
用的是同一个 `plugins.row.config` 槽位）：

```
GET  /dsh-math-fix/settings   → { settings: { enabled }, defaults }
POST /dsh-math-fix/settings   → { enabled: boolean } | { reset: true }
```

值持久化在 `$DSH_HOME/storages/dsh-math-fix-settings.json`，刷新页面、换窗口都保持。
关掉时会把隐藏的原节点还原、卸载重放节点，DOM 回到修复前的样子。

## 安装

```powershell
dsh plugin --profile web add https://github.com/Firefly-Star/dsh-math-fix
```

插件自带的 `cordis.patch.yml` 会插入 loader 行；装完刷新页面即可（不需要重启 `dsh web`，
boot 清单是每次请求现算的）。

## 验证方法

插件加载后会在 `window.__dshMathFix` 上挂一个调试入口：

```js
__dshMathFix.scan()              // 立刻全量扫一遍
__dshMathFix.state()             // { enabled, disposed, queued, hosts }
__dshMathFix.setEnabled(false)   // 等价于设置页里关掉
```

也可以自己造一块假红字验证：在页面里插一个

```html
<p><span class="katex-error">公式体$$ 后面的 Markdown</span></p>
```

插件应当把它替换成渲染好的内容。

## 边界与已知限制

- **只修"吞段落"这一种**：被吞掉的源码里必须还能找到第二个 `$$`（即原本的闭合定界符）。
  单条公式本身写错（比如 `\foo` 不存在）仍然显示红色源码 —— 那种情况没有信息可还原。
- **依赖 DSH 内部结构**：`.katex-error` 的类名、`MarkdownText` 的导出名、共享模块表
  （`require('@deepseek-ai/dsh-client-ui-primitives')`）都是内部实现，升级 DSH 后可能失效；
  失效时的表现是"插件不生效"，不会把页面搞坏（所有入口都有 try/catch，失败就保持原样）。
- **DOM 层手术**：隐藏原节点 + 插入兄弟节点。React 重渲染时原节点会被换掉，插件会
  自动清理孤儿节点并重放；流式输出时源码变长也会触发重放刷新。
- **后台标签页会慢一点**：浏览器的定时器节流会把 16ms 的防抖拖到 1 秒以上；
  切回来或改一下设置立刻生效。
- 不改动会话记录、不改动模型输出，只影响显示。

## 文件

```
index.js             Host 半边：注册 settings 路由
lib/settings-store.js 设置读写 + $DSH_HOME 持久化
client.js            浏览器半边：修复引擎 + 设置卡片
cordis.patch.yml     bundle 层自带的插入行
```
