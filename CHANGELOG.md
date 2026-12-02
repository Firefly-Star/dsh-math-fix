# Changelog

## 0.2.0

- 开关从右下角浮标改为**插件设置页**（`plugins.row.config` 槽位），与 `dsh-notify` 一致。
- Host 侧新增 `/dsh-math-fix/settings` 路由，值持久化在
  `$DSH_HOME/storages/dsh-math-fix-settings.json`。
- 修复流式输出时重放内容不跟随更新（原先只在节点被替换时重放）。
- 修复后台标签页里 `requestAnimationFrame` 被暂停、以及防抖标志卡死导致
  "重新打开开关没反应"的两个问题。

## 0.1.0

- 首个版本：识别被跨行 `$$` 吞掉的红块，用原生 `MarkdownText` 重放。
