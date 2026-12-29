# tech-picks-feed

「技术热榜」工作台的数据源：每小时抓取一次，产出 `data/latest.json`。

- **GitHub**：最近 7 天新建、Star 最多的 20 个项目。
- **掘金**：掘金综合热榜前 12 篇文章。

数据文件对外地址（公开仓库，支持跨域读取）：

```
https://raw.githubusercontent.com/<owner>/tech-picks-feed/main/data/latest.json
```

## 结构

```json
{
  "generatedAt": "2026-12-29T05:32:06.485Z",
  "weekStart": "2026-12-22",
  "github": [{ "rank": 1, "name": "owner/repo", "url": "...", "desc": "...", "stars": 10960, "forks": 900, "lang": "Rust", "topics": [], "avatar": "..." }],
  "juejin": [{ "rank": 1, "title": "...", "url": "...", "author": "...", "category": "前端", "view": 2355, "like": 20, "collect": 7, "hot": 1296 }],
  "errors": []
}
```

## 本地运行

```sh
node scripts/fetch.mjs
```

`GITHUB_TOKEN` 可选：不设置时走 GitHub 匿名限流（搜索接口每分钟 10 次），设置后可提高额度。

## 定时任务

`.github/workflows/update.yml` 每小时第 7 分钟运行一次，推送 `scripts/` 变更时也会触发一次，也可在 Actions 页面手动触发。
