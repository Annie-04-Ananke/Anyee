# Anyee｜书籍摘录 · 影视台词卡片创作工具

Anyee 是一个个人书籍与影视摘录视觉档案工具，包含两个彼此独立的创作入口，以及可嵌入 Notion 的动态摘录小部件。

## 产品范围

- **BOOK｜书籍摘录**：猫猫（6）、氛围（9）、手帐（6）、杂志（6）、文学（9）、极简（8），共 44 款。
- **FILM｜影视台词**：影视票根（5）、影视海报台词（2），共 7 款。
- **Notion 小部件**：影视台词展览读取「台词𝑳𝒊𝒏𝒆𝒔」；札记照片读取「札记·𝑸𝒖𝒐𝒕𝒆」页面正文图片，均由 Cloudflare Worker 动态读取并短期缓存。
- **卡片导出**：浏览器 Canvas 导出 PNG；图片与字体素材在浏览器本地处理。

## 工作台界面

- 顶部：Anyee 品牌、书籍 / 影视切换、Notion 摘录入口、明暗主题和我的作品。点击「Notion 摘录」会在主网页内部切换到嵌入式小部件视图；独立 `widget.html` 页面仍保留，可单独打开或嵌入 Notion。
- 左侧：创作导航与按系列折叠的模板栏，点开系列后可直接选具体模板。
- 中间：模板、内容、样式、装饰四个编辑页；包含配色、字体、比例、字段开关和自由字段。
- 右侧：大幅实时预览、下载 PNG、保存作品。
- 适配桌面和手机窄屏；作品、主题与自由字段目前保存在当前浏览器本地；保存作品时会压缩预览图和上传的原始图片，并保留可恢复的编辑信息，最多保留最近 8 份作品。

## 仓库内容

- `index.html`：书籍 / 影视卡片创作工作台，并内嵌 Notion 摘录小部件视图。
- `widget.html`：可嵌入 Notion 的影视台词展览。
- `photo-widget.html`：可嵌入 Notion 的札记照片小部件，包含旋转翻页、纯照片和 Anyee 手帐侧滑三种模式。
- `worker/src/index.js`：Cloudflare Worker，动态读取两套 Notion 数据，并通过短期缓存代理图片。
- `worker/wrangler.toml`：Worker 配置，预填已确认的 Notion Data Source ID 和字段名称。
- `docs/PRODUCT_SPEC.md`：确认版产品规格。
- `docs/NOTION_WIDGET_ARCHITECTURE.md`：Notion 接入、安全和部署步骤。

## 当前开发状态

- 已收到并核对系列 01–08 的参考图与细节图；系列 04–06 的六款杂志、九款文学、八款极简布局已逐款写入产品规格。
- 影视票根已拆为五种独立画法（黑色场记板长票、竖版影院票、横版复古电影票、黑底收藏票、可撕双联票）；影视海报的两款分别采用竖版蒙版与横版暗部留白，并按模板设置默认比例。
- 已将主工作台改为参考图中的四区桌面布局，并提供手机端响应式排列；书籍 / 影视顶部切换、系列折叠模板栏、四个编辑页、实时预览、明暗主题和本地作品收藏已接入。
- 左侧模板缩略图现在由各模板自己的 Canvas 预览动态生成，不再只显示通用图标；选择系列后会展示该系列每款模板的实际小图。
- 猫猫系列六款已改为独立场景绘制（花朵文本框、黄色草地、窗边喝茶、野餐格纹、蓝天跃猫、遮阳篷探头猫）。**仍有摄影背景、纸张实拍纹理、贴纸素材与字体细节需要进一步视觉校准；不能称 51 款都已达到像素级还原。**猫咪插画、真实摄影素材、纸张拼贴材质、逐款排版和导出效果仍需继续校准。
- Notion 小部件已切换为 GitHub Pages 前端 + Cloudflare Worker 动态读取 Notion。影视台词通过 `/public/api/quotes` 读取；札记照片通过 `/public/api/journal-photos` 读取。图片经 Worker 代理短期缓存，不再由札记照片同步任务下载并提交到 GitHub。
- Notion 数据字段已根据当前连接的数据库 schema 确认：`句子`（title）、`剧名`（text）、`角色`（select）、`配图`（files）。
- Notion Integration Token 只保存在 Cloudflare Worker Secret `NOTION_TOKEN` 中；不要提交到仓库文件，也不要放进前端页面。Integration 需要对台词数据源和「札记·𝑸𝒖𝒐𝒕𝒆」数据源具有读取权限。

## 修改与部署原则（长期约定）

- `widget.html` 与 `photo-widget.html` 是纯前端展示文件；只调整字体、颜色、布局、动画、交互或尺寸时，只更新 GitHub Pages，不重新部署 Cloudflare Worker。
- `worker/src/index.js` 是 Wrangler 实际部署入口；只有 Notion 数据读取、字段映射、图片代理、CORS、缓存或 Worker 配置发生变化时，才需要重新部署 Worker。
- `worker/cloudflare-worker-final.js` 是与实际入口保持同步的独立复制版本，供 Cloudflare Dashboard 粘贴部署时使用。
- 前端只依赖稳定接口：`GET /public/api/quotes`、`GET /public/api/journal-photos`、`GET /public/image/{pageId}`、`GET /public/journal-image/{blockId}`。除非接口契约本身变化，否则前端样式更新不应触碰 Worker。

## GitHub Pages

仓库：`Annie-04-Ananke/Anyee`

在仓库 Settings → Pages 中选择 Deploy from a branch，Branch 选择 `main`，目录选择 `/(root)`。发布后主站可访问卡片编辑器；`/widget.html` 是影视台词展览，`/photo-widget.html` 是札记照片小部件，均可通过 Notion 的 `/embed` 插入。

## 本地隐私

卡片输入、图片和字体在浏览器本地处理。Notion 小部件只读取用户明确授权给 Integration 的数据库，并且 Worker 只返回展示所需字段；当前 Worker 不提供写入 Notion 的能力。
