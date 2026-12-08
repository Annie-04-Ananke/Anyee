# Anyee · 个人书影音卡片工作室

这是 READO v3 的品牌更名版本。网站显示名称、页面标题、卡片导出文件名和收藏备份文件名已改为 **Anyee**。

> 为了兼容你此前在同一浏览器保存的卡片，内部浏览器存储键仍保留为 `readoCards`。这不会影响网站对外显示的名称。

## 本地运行

直接用浏览器打开 `index.html` 即可。PNG 导出依赖 CDN 加载 `html2canvas`，导出时需要联网。

## 免费部署到 GitHub Pages

1. 登录 GitHub，点击右上角 `+` → `New repository`。
2. 仓库名可填 `Anyee` 或 `anyee-card-studio`。如果希望网址是 `https://你的用户名.github.io/`，仓库名必须是 `你的用户名.github.io`。
3. 选择 `Public`，创建仓库。
4. 在仓库页面点击 `Add file` → `Upload files`，上传本文件夹中的 `index.html` 和 `README.md`，提交到 `main` 分支。
5. 打开仓库 `Settings` → `Pages`。
6. 在 `Build and deployment` 下，`Source` 选择 `Deploy from a branch`；`Branch` 选择 `main`，目录选择 `/(root)`，点击 `Save`。
7. 等待 GitHub Pages 部署完成。页面会显示公开网址，通常形如 `https://你的用户名.github.io/仓库名/`。
8. 用手机和电脑打开该网址即可访问。后续更新时，重新上传并提交修改后的文件即可。

## 当前功能与限制

- 静态网页可在 GitHub Pages 上托管，不需要服务器即可打开。
- 卡片编辑、模板选择、图片上传预览、颜色与比例设置、PNG 导出、浏览器本地收藏、JSON 备份与恢复均在浏览器端运行。
- 本地收藏只保存在当前浏览器，不会自动跨设备同步；换浏览器或设备时请使用备份/恢复。
- Notion 区域目前是演示数据，不会读取真实 Notion 数据库。真实 Notion 集成需要额外部署安全后端（例如 Cloudflare Workers），并通过服务端保存 Notion Integration Secret；不要将 Secret 写入公开仓库或前端代码。
- 这是根据参考图制作的现阶段网页版本，并非全部模板的像素级复刻。字体、浏览器和屏幕渲染可能造成差异。
