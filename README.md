# GitHub Publisher

本地 Web 工具，用来把本机项目创建为 GitHub 公开仓库并可选部署到 GitHub Pages。

## 使用

```bash
export GITHUB_TOKEN="你的 GitHub token"
npm install
npm run dev
```

打开 Vite 输出的本地地址，通常是 `http://127.0.0.1:5173`。

Token 需要具备创建仓库、推送代码和配置 Pages 的权限。
