import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { catalogPage, chapters, getNovel, normalize, rank, readChapter, searchTerms, siteSearch } from './source.mjs';
import { getComment, getMonthlyTickets, getRewards, listComments, paragraphComments } from './community.mjs';

const categories = ['魔幻', '玄幻', '古风', '科幻', '校园', '都市', '游戏', '同人', '悬疑'];
const statuses = ['连载中', '已完结'];
const file = process.env.SFACG_CATALOG_PATH || fileURLToPath(new URL('./data/catalog.sqlite', import.meta.url));
if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS progress (scope TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pages (scope TEXT, page INTEGER, fingerprint TEXT, PRIMARY KEY(scope,page));');
const putBook = db.prepare('INSERT INTO books VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
const findBook = db.prepare('SELECT data FROM books WHERE id=?');
const putProgress = db.prepare('INSERT INTO progress VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET data=excluded.data');
const findProgress = db.prepare('SELECT data FROM progress WHERE scope=?');
const putPage = db.prepare('INSERT OR REPLACE INTO pages VALUES (?,?,?)');
const previousPage = db.prepare('SELECT page FROM pages WHERE scope=? AND fingerprint=? AND page<? LIMIT 1');

function saveBook(book) {
  const prior = JSON.parse(findBook.get(book.id)?.data ?? '{}');
  const fields = Object.fromEntries(Object.entries(book).filter(([, value]) => value != null && value !== ''));
  putBook.run(book.id, JSON.stringify({ ...prior, ...fields }));
}

function coverage() {
  return {
    scope: 'SF轻小说公开网页书库与站内搜索',
    indexedBooks: db.prepare('SELECT COUNT(*) AS total FROM books').get().total,
    partitions: db.prepare('SELECT scope,data FROM progress ORDER BY scope').all().map(row => ({
      scope: row.scope, ...JSON.parse(row.data)
    })),
    gaps: ['App 书库覆盖未经验证', '网页分页可受平台显示上限及作品更新顺序变化影响', '书目索引可能保留已下架作品']
  };
}

let syncing = false;
async function syncCatalog({ category, status, maxPages, restart }) {
  if (syncing) throw new Error('当前进程已有书库同步任务');
  syncing = true;
  const scope = [category ?? '全部分类', status ?? '全部状态'].join('/');
  try {
    let state = JSON.parse(findProgress.get(scope)?.data ?? '{"nextPage":1,"pagesScanned":0}');
    if (restart) {
      db.prepare('DELETE FROM pages WHERE scope=?').run(scope);
      state = { nextPage: 1, pagesScanned: 0 };
      putProgress.run(scope, JSON.stringify(state));
    }
    for (let i = 0; i < maxPages && state.nextPage; i++) {
      const page = state.nextPage;
      let pageData;
      let fingerprint;
      try {
        pageData = await catalogPage(page, category ? String(categories.indexOf(category) + 21) : undefined,
          status ? String(statuses.indexOf(status)) : undefined);
        fingerprint = pageData.books.map(book => book.id).join(',');
        if (previousPage.get(scope, fingerprint, page)) throw new Error('书库重复返回已扫描页');
      } catch (error) {
        state.failure = { page, reason: error.message, at: new Date().toISOString() };
        putProgress.run(scope, JSON.stringify(state));
        break;
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const book of pageData.books) saveBook(status ? { ...book, status } : book);
        putPage.run(scope, page, fingerprint);
        state = { nextPage: pageData.next, pagesScanned: state.pagesScanned + 1, lastSuccessAt: new Date().toISOString(),
          pagination: pageData.next ? 'in_progress' : 'no_next_link' };
        putProgress.run(scope, JSON.stringify(state));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return { scope, ...state, coverage: coverage() };
  } finally {
    syncing = false;
  }
}

async function searchNovels({ query, mode, category, status, tags, limit }) {
  if (query && !normalize(query)) throw new Error('请输入至少一个文字或数字');
  const candidates = new Map();
  for (const row of db.prepare('SELECT data FROM books').iterate()) {
    const book = JSON.parse(row.data);
    candidates.set(book.id, book);
  }
  const queries = [];
  const failures = [];
  if (query && mode !== 'description') {
    for (const term of searchTerms(query)) {
      queries.push(term);
      try {
        const hits = await siteSearch(term);
        for (const book of hits) candidates.set(book.id, { ...book, ...candidates.get(book.id) });
        if (hits.some(book => rank(book, query, mode).score >= 95)) break;
      } catch (error) {
        failures.push({ term, reason: error.message });
      }
    }
  }
  const ranked = [...candidates.values()].map(book => ({ book, ...rank(book, query, mode) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.book.id) - Number(a.book.id));
  const results = [];
  const lookupLimit = Math.min(12, Math.max(limit, 3));
  let lookedUp = 0;
  let skippedUnverified = 0;
  for (const { book, score, match } of ranked) {
    if (category && book.category && book.category !== category) continue;
    if (status && book.status && book.status !== status) continue;
    const verify = !book.catalogUrl && (query && mode !== 'description' || status || tags.length || category && !book.category);
    let result = book;
    if (verify && lookedUp < lookupLimit) {
      lookedUp++;
      try {
        result = { ...book, ...await getNovel(book.id) };
        saveBook(result);
      } catch (error) {
        failures.push({ id: book.id, reason: error.message });
      }
    }
    if (verify && !result.catalogUrl) skippedUnverified++;
    if (category && result.category !== category || status && result.status !== status ||
        !tags.every(tag => result.tags?.includes(tag))) continue;
    results.push({ ...result, score, match, detailVerified: Boolean(result.catalogUrl) });
    if (results.length >= limit) break;
  }
  return { results, queries, failures, skippedUnverified, coverage: coverage(),
    discovery: mode === 'description' ? 'local_keyword' : 'local_and_official_search_first_page' };
}

const server = new McpServer({ name: 'sfacg-novel-mcp', version: '1.0.0' });
const id = z.string().regex(/^[1-9]\d{0,14}$/);
const category = z.enum(categories);
const status = z.enum(statuses);
const int = (min, max, fallback) => z.number().int().min(min).max(max).default(fallback);

function tool(name, description, inputSchema, action) {
  server.registerTool(name, { description, inputSchema }, async args => {
    try {
      const result = await action(args);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
}

tool('search_novels', '在菠萝包公开书目和官网搜索中按书名、作者或简介关键词找书。description 模式使用本地索引。', {
  query: z.string().trim().max(120).default(''), mode: z.enum(['auto', 'title', 'description']).default('auto'),
  category: category.optional(), status: status.optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(8).default([]), limit: int(1, 30, 8)
}, searchNovels);
tool('get_novel', '读取菠萝包官方作品页。', { id }, async ({ id }) => {
  const book = await getNovel(id);
  saveBook(book);
  return book;
});
tool('list_chapters', '读取官方章节目录。unverified 表示目录未确认该章是否可读。', {
  id, cursor: int(0, 100000, 0), limit: int(1, 100, 30)
}, async ({ id, cursor, limit }) => {
  const { url, entries } = await chapters(id);
  return { id, url, total: entries.length, chapters: entries.slice(cursor, cursor + limit),
    nextCursor: cursor + limit < entries.length ? cursor + limit : null };
});
tool('read_chapter', '从公开章节读取一段正文。返回字符范围与后续偏移量。', {
  id, chapterId: id, offset: int(0, 1000000, 0), limit: int(1, 12000, 4000)
}, ({ id, chapterId, offset, limit }) => readChapter(id, chapterId, offset, limit));
tool('get_catalog_status', '查看已收录书目、各分区同步进度和覆盖缺口。', {}, coverage);
tool('sync_catalog', '增量同步公开书目。可按分类和连载状态分区。中途失败后可再次调用续扫。', {
  category: category.optional(), status: status.optional(), maxPages: int(1, 30, 5),
  restart: z.boolean().default(false)
}, syncCatalog);
tool('list_comments', '分页读作品短评或长书评，社区维护时返回 maintenance。', {
  id, kind: z.enum(['short', 'long']).default('short'), sort: z.enum(['latest', 'popular']).default('latest'),
  page: int(1, 10000, 1), limit: int(1, 30, 10)
}, listComments);
tool('get_comment', '通过评论 ID 读取公开评论详情，支持按字符分段。', {
  id, commentId: id, offset: int(0, 1000000, 0), limit: int(1, 12000, 4000)
}, getComment);
tool('get_rewards', '读取作品公开打赏次数、排名、打赏榜和最近记录。', {
  id, limit: int(1, 50, 10)
}, getRewards);
tool('get_monthly_tickets', '读取作品公开本月月票数、排名和最近投票记录。', {
  id, limit: int(1, 50, 10)
}, getMonthlyTickets);
tool('list_paragraph_comments', '检查章节段评的公开来源状态。', { id, chapterId: id }, paragraphComments);

await server.connect(new StdioServerTransport());
