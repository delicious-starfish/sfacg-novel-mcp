import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'sfacg-smoke', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath, args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
  env: { ...process.env, SFACG_CATALOG_PATH: ':memory:' }
});
async function call(name, args = {}) {
  const value = await client.callTool({ name, arguments: args });
  assert.ok(!value.isError, JSON.stringify(value.content));
  return value.structuredContent;
}
await client.connect(transport);
try {
  assert.equal((await client.listTools()).tools.length, 11);
  assert.equal((await call('get_catalog_status')).indexedBooks, 0);
  const search = await call('search_novels', { query: '仿生女仆不是你的亡妻代餐', limit: 1 });
  assert.equal(search.results[0]?.id, '787892', JSON.stringify(search));
  assert.equal(search.results[0].match, 'fuzzy_title');
  assert.ok(search.results[0].detailVerified);
  const book = await call('get_novel', { id: '787892' });
  assert.equal(book.title, '仿生女仆不只是您的亡妻代餐');
  assert.equal(book.author, '赤松枫7');
  const directory = await call('list_chapters', { id: book.id, limit: 1 });
  assert.ok(directory.nextCursor);
  assert.equal(directory.chapters[0].chapterId, '10001201');
  const chapter = await call('read_chapter', { id: book.id, chapterId: '10001201', limit: 120 });
  assert.equal(chapter.status, 'ok');
  assert.equal(chapter.range.end, 120);
  assert.equal(chapter.nextOffset, 120);
  const sync = await call('sync_catalog', { category: '科幻', maxPages: 1 });
  assert.ok(!sync.failure, JSON.stringify(sync));
  assert.ok(sync.coverage.indexedBooks > 1);
  const resume = await call('sync_catalog', { category: '科幻', maxPages: 1 });
  assert.equal(resume.pagesScanned, 2, JSON.stringify(resume));
  const filtered = await call('search_novels', { category: '科幻', mode: 'description', limit: 3 });
  assert.equal(filtered.results.length, 3);
  assert.ok(filtered.results.every(item => item.category === '科幻'));
  const comments = await call('list_comments', { id: book.id, kind: 'long', limit: 2 });
  assert.ok(['ok', 'maintenance'].includes(comments.status));
  const review = await call('get_comment', { id: book.id, commentId: '17982857', limit: 120 });
  assert.equal(review.title, '关于两个世界观的融合与详略问题');
  assert.equal(review.range.end, 120);
  const rewards = await call('get_rewards', { id: book.id });
  assert.equal(rewards.title, book.title);
  assert.equal(typeof rewards.monthlyRewardCount, 'number');
  const votes = await call('get_monthly_tickets', { id: book.id });
  assert.equal(votes.title, book.title);
  assert.equal(typeof votes.monthlyTickets, 'number');
  const paragraphs = await call('list_paragraph_comments', { id: book.id, chapterId: '10001201' });
  assert.equal(paragraphs.status, 'unavailable');
  console.log(JSON.stringify({ comments: comments.status, review: review.title, rewards: rewards.monthlyRewardCount,
    votes: votes.monthlyTickets, paragraphComments: paragraphs.status }));
  console.log(JSON.stringify({ title: book.title, id: book.id, match: search.results[0].match,
    chapters: directory.total, firstChapter: chapter.title, range: chapter.range,
    syncedPages: resume.pagesScanned, indexedBooks: resume.coverage.indexedBooks }, null, 2));
} finally {
  await client.close();
}
