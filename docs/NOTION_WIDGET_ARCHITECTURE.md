# Anyee Notion 动态摘录小部件技术方案

## 目标
提供一个独立的 HTTPS 小部件页面，可通过 Notion 的 Embed 区块嵌入用户页面。小部件从用户明确授权的 Notion 数据库读取书籍摘录/影视台词，并按设定频率随机展示。

## 架构
- 前端：GitHub Pages（Anyee 仓库），负责设置界面、展示样式和交互。
- API：Cloudflare Worker 或 Pages Functions。
- 数据源：Notion API，经用户自己的 Notion integration 授权。
- Secret：Notion integration token 仅保存在 Cloudflare Worker secret，不得进入 HTML、JavaScript、GitHub 文件或 URL。
- 数据库 ID、属性映射和允许读取的数据库范围使用服务端配置；只开放读取所需数据。

## 连接流程
1. 用户在 Notion Developers 创建 internal integration。
2. 用户将目标数据库分享给该 integration。
3. 用户在安全的服务端设置流程中配置 token 和数据库 ID。
4. 后端调用 Notion API 读取数据库行及必要属性。
5. 前端调用 Anyee API 获取已过滤的摘录数据。
6. 前端随机展示并可跳转到对应 Notion 页面。

不得要求用户把 Notion token 发到聊天或填写进公开网页。需要提供 Cloudflare Dashboard secret 配置指引，或后续实现不暴露 token 的授权流程。

## 数据映射
初期支持用户指定：
- 摘录正文属性（必需）
- 作品名称
- 作者/导演
- 类型（书籍/电影/电视剧/综艺/纪录片等）
- 角色/人物
- 日期
- 页面 URL
- 封面/剧照（可选）
具体属性名称必须从用户授权数据库 schema 中读取后配置，不得预设。

## 展示与频率
- 每次打开/刷新随机：重新抽取一条。
- 每小时：前端按小时缓存同一条；用户主动点击“换一条”可跳过缓存。
- 每日：按用户时区的自然日固定一条；手动换一条可临时切换，次日重新抽取。
- 随机算法应尽量避免连续重复；若记录数量允许，保存最近展示 ID 列表。
- 支持按书籍/影视、类型或标签筛选。
- 点击摘录可打开对应 Notion 原始记录。
- 显示“换一条”、来源标题和可选日期；空数据、权限失效、API 限流时显示清楚的错误提示。

## 安全与隐私
- 不在客户端存放 Notion token。
- Worker API 仅返回小部件实际需要的字段。
- 对公开嵌入端点设置合理缓存、速率限制和错误处理。
- 不把用户的私有 Notion 内容写入日志。
- 用户可撤销数据库分享或删除服务端 secret 以断开连接。

## 待确认事项
- 用户最终选择的 Notion 数据库。
- 摘录正文、作品名称、类型、角色、日期、图片等属性的实际名称。
- 是否需要一个小部件同时混合书籍摘录与影视台词，或提供两个独立小部件模式。
- 小部件初始视觉模板与尺寸。
