#!/usr/bin/env node
// 抓取「最近一周 GitHub 高星项目」「掘金热榜文章」以及 WordPress 站点（APP喵 / 阿虚同学的储物间）各板块的更新，生成 data/latest.json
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
const ZH_CACHE = new URL('../data/zh-cache.json', import.meta.url);
const HAS_CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;
const NO_DESC = '暂无项目简介';

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

// ---------- 英文简介翻成中文（微软翻译为主，MyMemory 兜底，结果落缓存避免重复调用） ----------

function decodeEntities(s) {
  return String(s)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function loadZhCache() {
  try {
    return JSON.parse(readFileSync(ZH_CACHE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveZhCache(cache, rows) {
  let data = cache;
  if (Object.keys(cache).length > 1200) {
    // 缓存过大时只保留当前榜单用到的条目
    data = {};
    for (const r of rows) if (r.desc && cache[r.desc]) data[r.desc] = cache[r.desc];
  }
  mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
  writeFileSync(ZH_CACHE, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

async function msTranslateBatch(texts) {
  const auth = await fetch('https://edge.microsoft.com/translate/auth', {
    headers: { 'User-Agent': UA },
  });
  if (!auth.ok) throw new Error(`auth ${auth.status}`);
  const token = (await auth.text()).trim();
  if (!token) throw new Error('auth 返回空');
  const res = await fetch(
    'https://api-edge.cognitive.microsofttranslator.com/translate?api-version=3.0&from=en&to=zh-Hans',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'User-Agent': UA,
      },
      body: JSON.stringify(texts.map((t) => ({ Text: t }))),
    },
  );
  if (!res.ok) throw new Error(`translate ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json) || json.length !== texts.length) throw new Error('translate 返回条数不符');
  return json.map((item) => (item?.translations?.[0]?.text || '').trim());
}

async function myMemoryTranslate(text) {
  const q = text.length > 480 ? text.slice(0, 480) : text;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=en|zh-CN`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`mymemory ${res.status}`);
  const json = await res.json();
  const raw = json?.responseData?.translatedText;
  if (!raw || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(raw)) throw new Error('mymemory 无有效译文');
  const zh = decodeEntities(raw).trim();
  if (!HAS_CJK.test(zh)) throw new Error('mymemory 译文不含中文');
  return zh;
}

async function attachChineseDesc(rows) {
  const cache = loadZhCache();
  const todo = [];

  for (const r of rows) {
    const text = (r.desc || '').trim();
    if (!text || text === NO_DESC || HAS_CJK.test(text)) {
      r.descZh = text || NO_DESC;
      continue;
    }
    if (cache[text]) {
      r.descZh = cache[text];
      continue;
    }
    todo.push(r);
  }

  if (todo.length) {
    let done = false;
    try {
      const zh = await msTranslateBatch(todo.map((r) => r.desc));
      todo.forEach((r, i) => {
        if (zh[i] && HAS_CJK.test(zh[i])) {
          r.descZh = zh[i];
          cache[r.desc] = zh[i];
        }
      });
      done = todo.every((r) => r.descZh);
      if (!done) console.warn('微软翻译部分缺失，剩余条目改用兜底接口');
    } catch (e) {
      console.warn(`微软翻译不可用：${e.message}，改用兜底接口`);
    }
    if (!done) {
      for (const r of todo) {
        if (r.descZh) continue;
        try {
          const zh = await myMemoryTranslate(r.desc);
          r.descZh = zh;
          cache[r.desc] = zh;
        } catch (e) {
          r.descZh = r.desc; // 实在翻不了就显示原文，页面会标注
        }
      }
    }
  }

  for (const r of rows) if (!r.descZh) r.descZh = r.desc || NO_DESC;
  saveZhCache(cache, rows);
  return rows;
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

// ---------- WordPress 站点（APP喵 / 阿虚同学的储物间）：各板块一周内发布的内容 ----------

const WP_SITES = {
  appmiu: {
    base: 'https://www.appmiu.com/wp-json/wp/v2',
    boardMax: 8,
    weekMax: 6,
    fallback: 5,
  },
  ahhhhfs: {
    base: 'https://www.ahhhhfs.com/wp-json/wp/v2',
    boardMax: 8,
    weekMax: 6,
    fallback: 5,
  },
};

function decodeWp(html) {
  return decodeEntities(String(html || ''))
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function wpJSON(base, path) {
  const res = await fetch(`${base}/${path}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`${new URL(base).host} ${path} 返回 ${res.status}`);
  return res.json();
}

async function fetchWpBoards({ base, boardMax, weekMax, fallback }) {
  const boards = await wpJSON(
    base,
    'categories?parent=0&per_page=100&orderby=count&order=desc&_fields=id,name,count',
  );
  const cutoff = Date.now() - DAYS * 86400000;
  const out = [];

  for (const board of boards.slice(0, boardMax)) {
    let posts;
    try {
      posts = await wpJSON(
        base,
        `posts?categories=${board.id}&per_page=20&orderby=date&order=desc&_fields=id,date,link,title`,
      );
    } catch {
      continue; // 单个板块失败不影响整体
    }
    const rows = posts
      .map((p) => ({
        id: p.id,
        title: decodeWp(p.title?.rendered),
        url: p.link,
        date: String(p.date || '').slice(0, 10),
        board: decodeWp(board.name),
      }))
      .filter((r) => r.title && r.url);
    if (!rows.length) continue;

    const week = rows.filter((r) => Date.parse(`${r.date}T00:00:00+08:00`) >= cutoff);
    const picked = week.length ? week.slice(0, weekMax) : rows.slice(0, fallback);
    out.push({
      id: board.id,
      name: decodeWp(board.name),
      total: board.count || 0,
      weekCount: Math.min(week.length, weekMax),
      items: picked.map((r) => ({ ...r, week: week.some((w) => w.id === r.id) })),
    });
  }

  const count = out.reduce((n, b) => n + b.items.length, 0);
  const weekCount = out.reduce((n, b) => n + b.weekCount, 0);
  return { boards: out, count, weekCount };
}

function fetchAppmiu() {
  return fetchWpBoards(WP_SITES.appmiu);
}

function fetchAhhhhfs() {
  return fetchWpBoards(WP_SITES.ahhhhfs);
}

async function main() {
  const weekStart = isoDate(new Date(Date.now() - DAYS * 86400000));
  const result = {
    generatedAt: new Date().toISOString(),
    weekStart,
    source: 'tech-picks-feed',
    github: [],
    juejin: [],
    appmiu: { boards: [], count: 0, weekCount: 0 },
    ahhhhfs: { boards: [], count: 0, weekCount: 0 },
    errors: [],
  };

  const [github, juejin, appmiu, ahhhhfs] = await Promise.allSettled([
    fetchGithub(),
    fetchCategories().then(fetchJuejin),
    fetchAppmiu(),
    fetchAhhhhfs(),
  ]);

  if (github.status === 'fulfilled') {
    try {
      result.github = await attachChineseDesc(github.value);
    } catch (e) {
      result.github = github.value;
      result.errors.push(`简介翻译：${e?.message || e}`);
    }
  } else {
    result.errors.push(`GitHub：${github.reason?.message || github.reason}`);
  }

  if (juejin.status === 'fulfilled') result.juejin = juejin.value;
  else result.errors.push(`掘金：${juejin.reason?.message || juejin.reason}`);

  if (appmiu.status === 'fulfilled') result.appmiu = appmiu.value;
  else result.errors.push(`APP喵：${appmiu.reason?.message || appmiu.reason}`);

  if (ahhhhfs.status === 'fulfilled') result.ahhhhfs = ahhhhfs.value;
  else result.errors.push(`阿虚同学：${ahhhhfs.reason?.message || ahhhhfs.reason}`);

  // 单个来源失败时沿用上一份结果，避免页面直接空掉
  if (existsSync(OUT) && result.errors.length) {
    try {
      const prev = JSON.parse(readFileSync(OUT, 'utf8'));
      if (!result.github.length) result.github = prev.github || [];
      if (!result.juejin.length) result.juejin = prev.juejin || [];
      if (!result.appmiu.count && prev.appmiu) result.appmiu = prev.appmiu;
      if (!result.ahhhhfs.count && prev.ahhhhfs) result.ahhhhfs = prev.ahhhhfs;
      result.stale = true;
    } catch {
      /* 忽略旧数据读取失败 */
    }
  }

  if (!result.github.length && !result.juejin.length && !result.appmiu.count && !result.ahhhhfs.count) {
    console.error('四个来源都没有数据：', result.errors.join(' | '));
    process.exit(1);
  }

  mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(
    `已生成 data/latest.json：GitHub ${result.github.length} 条，掘金 ${result.juejin.length} 条，` +
      `APP喵 ${result.appmiu.boards.length} 板块 / ${result.appmiu.count} 条，` +
      `阿虚同学 ${result.ahhhhfs.boards.length} 板块 / ${result.ahhhhfs.count} 条` +
      (result.errors.length ? `；异常 ${result.errors.join(' | ')}` : ''),
  );
}

main().catch((error) => {
  console.error('生成失败：', error);
  process.exit(1);
});
