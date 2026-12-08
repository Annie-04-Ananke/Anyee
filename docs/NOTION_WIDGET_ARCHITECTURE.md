# Anyee Notion 动态摘录小部件

## 当前接入对象（已核对数据库 schema）

Notion 数据库：**台词𝑳𝒊𝒏𝒆𝒔**

Data Source ID：
`27f481e6-bf6e-8104-89c7-000b77108455`

字段映射（属性名称按 Notion 当前 schema 使用）：

| Notion 属性 | 类型 | 小部件用途 |
|---|---|---|
| `句子` | title | 台词正文 |
| `剧名` | text | 作品名称 |
| `角色` | select | 角色名称 |
| `配图` | files | 可选剧照 / 摘录配图 |
| 页面 URL | 系统字段 | 点击返回 Notion 原始记录 |

当前读取只涉及上述字段，不会修改 Notion 页面或数据库。

## 架构

- 前端：GitHub Pages，仓库中的 `widget.html`。
- API：Cloudflare Worker，源码在 `worker/src/index.js`。
- Notion API：使用 `POST /v1/data_sources/{data_source_id}/query`，Notion-Version 为 `2026-12-01`。
- Secret：Notion Integration Token 只保存在 Cloudflare Worker Secret `NOTION_TOKEN`。
- Data Source ID 和字段名是非敏感配置，预填在 `worker/wrangler.toml`。
- Worker 最多读取 5 页、每页 100 条（最多 500 条）；响应缓存 60 秒。超出时在响应中标记 `truncated`。

## 连接步骤

### 1. 在 Notion 创建只读 Integration

1. 打开 Notion Developers 的 My integrations 页面并创建 Internal Integration。
2. 只授予读取内容所需的能力（Read content）；不需要更新、插入或删除权限。
3. 复制 Integration Secret。**不要把它发给 ChatGPT、放进 GitHub 文件或填入公开网页。**

### 2. 将数据库分享给 Integration

1. 打开 Notion「台词𝑳𝒊𝒏𝒆𝒔」数据库。
2. 使用数据库右上角菜单中的 Connections / Add connections，将刚创建的 Integration 加入。
3. 确认 Integration 可以读取数据库中的行。

### 3. 部署 Cloudflare Worker

1. 登录 Cloudflare Dashboard → Workers & Pages → Create → Worker。
2. 创建 Worker，建议命名为 `anyee-notion-widget`。
3. 打开仓库中的 `worker/src/index.js`，复制完整代码到 Worker 的编辑器。
4. 在 Worker Settings → Variables and Secrets 中添加以下普通变量：
   - `NOTION_DATA_SOURCE_ID` = `27f481e6-bf6e-8104-89c7-000b77108455`
   - `NOTION_VERSION` = `2026-12-01`
   - `QUOTE_PROPERTY` = `句子`
   - `WORK_PROPERTY` = `剧名`
   - `ROLE_PROPERTY` = `角色`
   - `IMAGE_PROPERTY` = `配图`
5. 在同一页面添加 Secret：
   - 名称：`NOTION_TOKEN`
   - 值：粘贴刚才从 Notion Integration 复制的 Secret。
6. 再添加一个独立的 Secret：
   - 名称：`WIDGET_ACCESS_KEY`
   - 值：自行生成一串足够长的随机访问键（建议至少 32 个随机字符）；它不是 Notion token，也不要在聊天中发送。
7. 保存并 Deploy。

`WIDGET_ACCESS_KEY` 是必需的。它与 Notion token 完全分开；小部件链接需要带上 `key` 参数，Worker 才会返回数据。

也可以用 Wrangler CLI 部署：在 `worker/` 目录运行 `npx wrangler deploy`，然后通过 `npx wrangler secret put NOTION_TOKEN` 设置 Secret。不要创建或提交包含真实 token 的 `.env` 文件。

### 4. 检查 Worker

打开：

- `https://你的-worker.workers.dev/healthz`：检查是否已配置 token 和 data source。
- `https://你的-worker.workers.dev/api/quotes`：应返回 `items` 数组，包含 `quote`、`work`、`role`、`image` 和 `notionUrl`。

测试数据接口时需要在 URL 后附加 `?key=你设置的访问键`。如果没有配置访问键，Worker 会返回 503；访问键错误则返回 401。

### 5. 嵌入 Notion

1. 确认 GitHub Pages 已启用，主站部署后访问仓库下的 `widget.html`。
2. 组合以下 URL（替换 Worker 域名）：

```text
https://你的GitHub用户名.github.io/Anyee/widget.html?api=https%3A%2F%2F你的-worker.workers.dev&key=你的访问键&frequency=daily&slot=main-lines&theme=paper
```

3. 在 Notion 页面输入 `/embed`，粘贴该 URL。
4. 小部件支持 `frequency`：`refresh`（每次刷新随机）、`hourly`（每小时固定一条）、`daily`（每日固定一条）；按钮可手动换一条。
5. `theme` 支持 `paper`、`sage`、`dark`；`slot` 用于区分同一页面里的多个小部件实例。
6. URL 中必须包含 `&key=访问键`。此键与 Notion token 不同，但拥有小部件页面访问权限的人也能看到这条嵌入链接。

频率控制是在小部件浏览器端缓存选择结果，不是后台定时推送。随机算法会尽量避免连续重复。

## API 行为与限制

当前版本头使用 Notion API 版本 `2026-12-01`；查询时通过 `filter_properties` 只请求句子、剧名、角色和配图四项，不读取数据库中无关字段。


- 只开放 `GET /api/quotes` 和 `GET /healthz`；不会写入或修改 Notion。
- `WIDGET_ACCESS_KEY` 必须配置；缺失时 API fail closed（503），错误时返回 401。
- 返回经过字段白名单筛选的数据，不会返回整行所有属性。
- Notion 图片链接可能是短期签名链接；Worker 缓存 60 秒，若图片过期，重新加载即可获取新链接。
- 当前版本读取最多 500 条，若数据库更多，响应中的 `truncated` 会为 true。
- Notion API 不可用、权限不足或 Secret 未配置时，前端显示连接错误，不会伪造示例数据为真实摘录。

## 参考

- Notion API data source query：`POST /v1/data_sources/{data_source_id}/query`，Notion-Version `2026-12-01`。
- Cloudflare Workers Secrets：在 Worker Settings → Variables and Secrets 中以 Secret 保存 API token。
