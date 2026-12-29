#!/usr/bin/env node
// 抓取「最近一周 GitHub 高星项目」与「掘金热榜文章」，生成 data/latest.json
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DAYS = 7;
const GITHUB_TOP_N = 20;
const GITHUB_FETCH_N = 30;
const JUEJIN_TOP_N = 12;
// 过滤明显不适合放进工作台的刷榜仓库
const GITHUB_BLOCKLIST = /\bnsfw\b|18\+|porn|adult content|casino|gambling|onlyfan/i;
const OUT = new URL('../data/latest.json', import.meta.url);

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

async function fetchGithub() {
  const since = isoDate(new Date(Date.now() - DAYS * 86400000));
  const query = encodeURIComponent(`created:>=${since}`);
  const url = `https://api.github.com/search/repositories?q=${query}&sort=stars&order=desc&per_page=${GITHUB_FETCH_N}`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': UA };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const json = await res.json();
  const rows = [];
  for (const repo of json.items || []) {
    const desc = (repo.description || '').replace(/\s+/g, ' ').trim();
    if (GITHUB_BLOCKLIST.test(`${repo.full_name} ${desc}`)) continue;
    rows.push({
      rank: rows.length + 1,
      name: repo.full_name,
      url: repo.html_url,
      desc: desc || '暂无项目简介',
      stars: repo.stargazers_count,
      forks: repo.forks_count,
      lang: repo.language || '未标注',
      topics: (repo.topics || []).slice(0, 3),
      avatar: repo.owner?.avatar_url || '',
    });
    if (rows.length >= GITHUB_TOP_N) break;
  }
  return rows;
}

const CATEGORY_FALLBACK = {
  7717586684593831946: 'AI 编程',
  6809637769959178254: '后端',
  6809637767543259144: '前端',
  6809635626879549454: 'Android',
  7717904997152718898: '客户端',
  6809635626661445640: 'iOS',
  6809637773935378440: '人工智能',
  6809637771511070734: '开发工具',
  6809637776263217160: '代码人生',
  6809637772874219534: '阅读',
};

const JUEJIN_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://juejin.cn/',
  Origin: 'https://juejin.cn',
};

async function fetchCategories() {
  const res = await fetch('https://api.juejin.cn/tag_api/v1/query_category_briefs?aid=2608', {
    headers: JUEJIN_HEADERS,
  });
  if (!res.ok) throw new Error(`掘金分类接口 ${res.status}`);
  const json = await res.json();
  const map = { ...CATEGORY_FALLBACK };
  for (const item of json.data || []) {
    if (item?.category_id && item?.category_name) map[item.category_id] = item.category_name;
  }
  return map;
}

async function fetchJuejin(categories) {
  const res = await fetch(
    'https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot&aid=2608&uuid=7000000000000000000',
    { headers: JUEJIN_HEADERS },
  );
  if (!res.ok) throw new Error(`掘金热榜接口 ${res.status}`);
  const json = await res.json();
  if (json.err_no !== 0) throw new Error(`掘金热榜返回 ${json.err_no} ${json.err_msg || ''}`);
  const rows = [];
  for (const item of json.data || []) {
    const content = item.content || {};
    const counter = item.content_counter || {};
    const id = content.content_id;
    const title = (content.title || '').trim();
    if (!id || !title) continue;
    rows.push({
      rank: rows.length + 1,
      title,
      url: `https://juejin.cn/post/${id}`,
      author: item.author?.name || '掘金用户',
      category: categories[content.category_id] || '综合',
      view: counter.view || 0,
      like: counter.like || 0,
      collect: counter.collect || 0,
      hot: counter.hot_rank || 0,
    });
    if (rows.length >= JUEJIN_TOP_N) break;
  }
  return rows;
}

async function main() {
  const weekStart = isoDate(new Date(Date.now() - DAYS * 86400000));
  const result = {
    generatedAt: new Date().toISOString(),
    weekStart,
    source: 'tech-picks-feed',
    github: [],
    juejin: [],
    errors: [],
  };

  const [github, juejin] = await Promise.allSettled([
    fetchGithub(),
    fetchCategories().then(fetchJuejin),
  ]);

  if (github.status === 'fulfilled') result.github = github.value;
  else result.errors.push(`GitHub：${github.reason?.message || github.reason}`);

  if (juejin.status === 'fulfilled') result.juejin = juejin.value;
  else result.errors.push(`掘金：${juejin.reason?.message || juejin.reason}`);

  // 单个来源失败时沿用上一份结果，避免页面直接空掉
  if (existsSync(OUT) && result.errors.length) {
    try {
      const prev = JSON.parse(readFileSync(OUT, 'utf8'));
      if (!result.github.length) result.github = prev.github || [];
      if (!result.juejin.length) result.juejin = prev.juejin || [];
      result.stale = true;
    } catch {
      /* 忽略旧数据读取失败 */
    }
  }

  if (!result.github.length && !result.juejin.length) {
    console.error('两个来源都没有数据：', result.errors.join(' | '));
    process.exit(1);
  }

  mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(
    `已生成 data/latest.json：GitHub ${result.github.length} 条，掘金 ${result.juejin.length} 条` +
      (result.errors.length ? `；异常 ${result.errors.join(' | ')}` : ''),
  );
}

main().catch((error) => {
  console.error('生成失败：', error);
  process.exit(1);
});
