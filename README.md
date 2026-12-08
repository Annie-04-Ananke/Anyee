# Anyee｜书籍摘录 · 影视台词卡片创作工具

Anyee 是一个个人书籍与影视摘录视觉档案工具，包含两个彼此独立的创作入口，以及可嵌入 Notion 的动态摘录小部件。

## 产品范围

- **BOOK｜书籍摘录**：猫猫（6）、氛围（9）、手帐（6）、杂志（6）、文学（9）、极简（8），共 44 款。
- **FILM｜影视台词**：影视票根（5）、影视海报台词（2），共 7 款。
- **Notion 小部件**：读取用户授权的「台词𝑳𝒊𝒏𝒆𝒔」数据库，随机展示句子、剧名、角色和可选配图。
- **卡片导出**：浏览器 Canvas 导出 PNG；图片与字体素材在浏览器本地处理。

## 仓库内容

- `index.html`：书籍 / 影视卡片创作原型。
- `widget.html`：可嵌入 Notion 的动态摘录小部件前端。
- `worker/src/index.js`：Cloudflare Worker，只读读取 Notion 数据并返回小部件必要字段。
- `worker/wrangler.toml`：Worker 配置，预填已确认的 Notion Data Source ID 和字段名称。
- `docs/PRODUCT_SPEC.md`：确认版产品规格。
- `docs/NOTION_WIDGET_ARCHITECTURE.md`：Notion 接入、安全和部署步骤。

## 当前开发状态

- 已收到并核对系列 01–08 的参考图与细节图；系列 04–06 的六款杂志、九款文学、八款极简布局已逐款写入产品规格。
- 影视票根已拆为五种独立画法（黑色场记板长票、竖版影院票、横版复古电影票、黑底收藏票、可撕双联票）；影视海报的两款分别采用竖版蒙版与横版暗部留白，并按模板设置默认比例。
- 已有可运行的卡片编辑原型和 51 个模板选择入口；**51 个模板尚未全部完成逐款高保真视觉还原**。猫咪插画、真实摄影素材、纸张拼贴材质、逐款排版和导出效果仍需继续校准。
- Notion 小部件前端和安全 API 源码已加入仓库；**尚未连接 Notion Integration Token，也尚未部署 Cloudflare Worker**。Worker 部署时必须在 Cloudflare Secrets 中设置 `NOTION_TOKEN` 与独立的 `WIDGET_ACCESS_KEY`。配置前不会读取实际数据库数据。
- Notion 数据字段已根据当前连接的数据库 schema 确认：`句子`（title）、`剧名`（text）、`角色`（select）、`配图`（files）。
- Notion token 只能放进 Cloudflare Worker Secret；不要提交到 GitHub，也不要发在聊天中。

## GitHub Pages

仓库：`Annie-04-Ananke/Anyee`

在仓库 Settings → Pages 中选择 Deploy from a branch，Branch 选择 `main`，目录选择 `/(root)`。发布后主站可访问卡片编辑器，`/widget.html` 是可用于 Notion Embed 的独立页面。

## 本地隐私

卡片输入、图片和字体在浏览器本地处理。Notion 小部件只读取用户明确授权给 Integration 的数据库，并且 Worker 只返回展示所需字段；当前 Worker 不提供写入 Notion 的能力。
