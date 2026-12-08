# Anyee Notion 动态摘录小部件

## 数据来源

Notion 数据库：**台词𝑳𝒊𝒏𝒆𝒔**

Data Source ID：`27f481e6-bf6e-8104-89c7-000b77108455`

字段映射：

| Notion 属性 | 类型 | 小部件用途 |
|---|---|---|
| `句子` | title | 台词正文 |
| `剧名` | text / rich_text | 作品名称 |
| `角色` | select | 角色名称 |
| `配图` | files | 可选配图 |
| 页面 URL | 系统字段 | 返回 Notion 原始记录 |

只读取上述字段，不会修改 Notion 页面或数据库。

## 新架构

- 前端：GitHub Pages，`widget.html`。
- 同步：GitHub Actions，工作流 `.github/workflows/sync-notion-quotes.yml`。
- 同步脚本：`scripts/sync-notion-quotes.js`。
- 静态数据：`data/quotes.json`。
- 频率：每小时自动同步一次，也可在 Actions 页面手动运行。
- 不需要 Cloudflare Worker、Vercel、Netlify 或独立服务器。

## 一次性设置

### 1. Notion Integration

1. 在 Notion Developers 创建 Internal Integration。
2. 只授予 **Read content** 权限，不需要更新、插入或删除权限。
3. 在「台词𝑳𝒊𝒏𝒆𝒔」数据源的 Connections / Add connections 中添加该 Integration。
4. 复制 Integration Secret。不要把它发给 ChatGPT，也不要写入仓库文件。

### 2. 将 Token 保存到 GitHub Secret

1. 打开 GitHub 仓库 `Annie-04-Ananke/Anyee`。
2. 进入 Settings → Secrets and variables → Actions。
3. 点击 New repository secret。
4. Name 填写 `NOTION_TOKEN`。
5. Secret 填写 Notion Integration Secret，然后保存。

Token 只保存在 GitHub Secret 中，工作流运行时才会读取。

### 3. 首次运行

1. 打开仓库 Actions。
2. 选择 **Sync Notion quotes** 工作流。
3. 点击 Run workflow。
4. 等待任务显示绿色成功状态。
5. 成功后，脚本会更新 `data/quotes.json`，并自动提交同步结果。

之后工作流每小时自动运行一次。GitHub 的定时任务可能有几分钟延迟；也可以随时手动运行。

## 小部件

小部件直接读取同仓库的 `data/quotes.json`，无需 API 地址或访问密钥。原有功能保留：

- 每次刷新随机 / 每小时更换 / 每日更换
- 手动换一条
- paper / sage / dark 三种主题
- 显示作品、角色、可选配图
- 点击返回 Notion 原始记录

GitHub Pages 发布后，独立页面为：

`https://annie-04-ananke.github.io/Anyee/widget.html`

在 Notion 页面使用 `/embed` 嵌入该地址即可。

## 隐私与限制

- 数据同步是单向的：Notion → GitHub Pages；不会向 Notion 写入任何内容。
- `data/quotes.json` 会随 GitHub Pages 对外公开，因此只应同步你愿意公开展示的台词、作品名、角色和配图。
- Notion Integration Token 不会进入生成的 JSON，也不会进入网页代码。
- Notion 托管文件的图片 URL 可能有时效；定时同步会刷新图片链接。
- 同步间隔为每小时，不是实时推送。
- 如果数据库暂时无法读取，工作流会失败并保留上一次成功的数据文件，不会用空数据覆盖旧内容。
