# Anyee Notion 小部件架构

Anyee 使用 GitHub Pages 托管前端，Cloudflare Worker 安全读取 Notion，并短期缓存 JSON 和图片。Notion Token 只保存在 Worker Secret 中，不写入网页或 GitHub。

## 影视台词展览

- 前端：`widget.html`
- Notion 数据源：`台词𝑳𝒊𝒏𝒆𝒔`
- Data Source ID：`27f481e6-bf6e-8104-89c7-000b77108455`
- API：`/public/api/quotes`
- 图片代理：`/public/image/{Notion page id}`

字段映射：

| Notion 属性 | 用途 |
|---|---|
| `句子` | 台词正文 |
| `剧名` | 作品名称 |
| `角色` | 角色名称 |
| `配图` | 可选配图 |

## 札记照片

- 前端：`photo-widget.html`
- Notion 数据源：`札记·𝑸𝒖𝒐𝒕𝒆` 下的 `𝑸𝒖𝒐𝒕𝒆` 数据源
- Data Source ID：`431481e6-bf6e-8099-bbab-000b2b9c87c5`
- 图书关联属性：`🏰 阅读计划`
- API：`/public/api/journal-photos`
- 图片代理：`/public/journal-image/{Notion image block id}`

照片从每条札记页面正文中的 image block 读取，而不是从「阅读计划」表格的封面或文件属性读取。图片 block 的 caption 作为 ALT/说明；没有 caption 时显示关联的图书页面标题。不会自动生成 ALT，也不会向 Notion 新增属性或写入内容。

### 三种展示模式

1. **札记照片**：米白褶皱纸背景；点击照片以 3D 旋转翻页，背面显示 ALT 或图书标题。
2. **纯照片**：正面无卡片背景；点击照片以 3D 旋转翻页，背面使用协调单色与褶皱纸纹理，并显示 ALT 或图书标题。
3. **Anyee 手帐**：褶皱纸质手帐布局；点击拍立得照片，说明卡片从侧面滑出；顶部提供「换一张」。

三种模式共享同一份照片列表、每日自动选图、手动换图和自定义宽高。展示设置保存在当前浏览器。

## Cloudflare Worker

Worker 名称：`anyee-notion-widget`

配置文件：`worker/wrangler.toml`

需要在 Cloudflare Worker 的 Secrets 中配置：

- `NOTION_TOKEN`：Notion Integration Secret。只放在 Worker Secret，不要放入 GitHub 源码或前端。
 
`NOTION_DATA_SOURCE_ID` 和 `JOURNAL_DATA_SOURCE_ID` 等数据源 ID 已在 Worker 配置中声明。Integration 必须被分享至台词数据源和「札记·𝑸𝒖𝒐𝒕𝒆」数据源，并具有读取内容权限。

缓存策略：

- 札记/台词 JSON：短期缓存约 10 秒。
- 图片代理响应：短期缓存约 180 秒。
- 缓存用于加速，不是永久图片存储；缓存可由 Cloudflare 自动淘汰。
- 札记照片不下载到 GitHub，不需要在仓库保存图片副本。

## Notion Embed 地址

GitHub Pages 发布后使用以下两个独立链接：

- 影视台词展览：`https://annie-04-ananke.github.io/Anyee/widget.html`
- 札记照片：`https://annie-04-ananke.github.io/Anyee/photo-widget.html`

在 Notion 页面输入 `/embed`，粘贴对应链接即可。

## 接口检查

部署 Worker 后，可打开 `https://anyee-notion-widget.2070482654.workers.dev/healthz?deep=1`。
此检查会分别读取两套 Notion 数据源，并实际抽查两边各一张图片的源文件，返回台词记录数、配图数、札记照片数、图片格式与字节数，以及各项读取结果。正常时顶层 `ok` 应为 `true`。

`/public/api/quotes` 的稳定字段为 `items[].quote`、`items[].work`、`items[].role`、`items[].image` 和 `items[].notionUrl`；`/public/api/journal-photos` 的稳定字段为 `items[].id`、`items[].pageId`、`items[].title`、`items[].alt`、`items[].image` 和 `items[].notionUrl`。两个图片代理会根据 Notion 页面/图片块的当前文件地址读取图片，避免把短期签名链接直接交给前端。

## 维护注意

- **展示层与数据层分离**：
  - 只改颜色、字体、字号、布局、尺寸、动画、翻页效果、按钮位置等展示效果：只改 `widget.html` 或 `photo-widget.html`，不重新部署 Worker。
  - 两个前端只依赖本文件列出的固定 API 路径和字段；只要 API 契约不变，前端改版无需后端配合。
  - Worker 只负责 Notion 读取、字段整理、图片代理、CORS 和短期缓存；不要把展示逻辑写进 Worker。
  - 只有 Notion 字段映射、数据源、图片提取/代理、CORS、缓存策略或 API 响应契约变化时，才修改并重新部署 Worker。
- `worker/src/index.js` 是 Wrangler 部署入口；`worker/cloudflare-worker-final.js` 是供 Cloudflare Dashboard 直接粘贴的代码副本；`worker/cloudflare-worker-replacement.js` 也保持同一版本。三个文件必须完全一致。
- 当前 Worker 固定使用 Notion API 版本 `2025-09-03`，并为 JSON、图片、错误响应和 OPTIONS 预检统一提供跨域响应头。前端请求显式使用 CORS 模式且不携带凭据。
- Cloudflare Dashboard 粘贴部署时，使用 `worker/cloudflare-worker-final.js` 的完整内容；保留现有 `NOTION_TOKEN` Secret，不要把 Token 写进代码。部署后先检查 `/healthz`，再检查 `/healthz?deep=1`。深度检查应分别验证台词数据、札记照片数据以及两类图片源。
- 修改前端样式只改对应 HTML 页面，不需要改动另一小部件。
- 修改 Worker 数据读取逻辑后，需要重新部署 Cloudflare Worker。
- 请勿重新启用旧的 `sync-notion-reading-photos` 静态下载任务；该任务读取的旧文件属性并不是当前札记照片来源，而且会把图片下载到 GitHub。
