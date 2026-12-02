import { load } from 'cheerio';

export const origin = 'https://book.sfacg.com';
export const bookUrl = id => origin + '/Novel/' + id + '/';
const clean = value => value.replace(/\s+/g, ' ').trim();
export const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

let queue = Promise.resolve();
export function request(url, parse, options = {}) {
  const result = queue.then(async () => {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000),
      ...options, headers: { 'User-Agent': 'SFACG-Novel-MCP/1.0', ...options.headers } });
    if (!response.ok) throw new Error('SFACG HTTP ' + response.status);
    return parse(await response.text());
  });
  queue = result.catch(() => {}).then(() => new Promise(resolve => setTimeout(resolve, 500)));
  return result;
}

export const html = url => request(url, load);

function linkedId(href) {
  const url = new URL(href, origin);
  return url.hostname === 'book.sfacg.com' ? /^\/Novel\/(\d+)\/?$/i.exec(url.pathname)?.[1] : undefined;
}

function synopsis($, row) {
  const nodes = row.contents().toArray();
  const lastBreak = nodes.findLastIndex(node => node.name === 'br');
  return lastBreak < 0 ? '' : clean(nodes.slice(lastBreak + 1).map(node => $(node).text()).join(' '));
}

export async function catalogPage(page, category, status) {
  const params = new URLSearchParams({ PageIndex: String(page) });
  if (category) params.set('tid', category);
  if (status !== undefined) params.set('if', status);
  const url = origin + '/List/default.aspx?' + params;
  const $ = await html(url);
  const books = $('.Comic_Pic_List li strong a[href]').toArray().flatMap(node => {
    const a = $(node);
    const id = linkedId(a.attr('href'));
    if (!id) return [];
    const row = a.closest('li');
    return [{ id, url: bookUrl(id), title: clean(a.text()),
      author: clean(row.find('a[id*="AuthorLink"]').text()),
      category: clean(row.find('a[href*="tid="]').text()),
      synopsis: synopsis($, row), source: url,
      wordCount: Number(row.text().match(/(\d+)字/)?.[1]) || null,
      updated: row.text().match(/\d{4}\/\d{1,2}\/\d{1,2}/)?.[0] ?? null }];
  });
  const current = Number($('.pagebarCurrent').text().trim() || 1);
  if (!books.length || current !== page) throw new Error('书库页面为空或页码与请求不符');
  const nextHref = $('.pagebarNext a[href]').attr('href');
  const next = nextHref ? Number(new URL(nextHref, origin).searchParams.get('PageIndex')) : null;
  if (nextHref && next !== page + 1) throw new Error('书库下一页链接异常');
  return { books, next };
}

export async function getNovel(id) {
  const url = bookUrl(id);
  const $ = await html(url);
  const title = clean($('.summary-content h1 .text').clone().children().remove().end().text());
  if (!title) throw new Error('作品不存在或作品页格式无法识别');
  const detail = $('.count-detail').text();
  return { id, url, title, author: clean($('.author-name').text()),
    category: detail.match(/类型：([^\s]+)/)?.[1] ?? null,
    wordCount: Number(detail.match(/字数：(\d+)字/)?.[1]) || null,
    status: detail.match(/\[(连载中|已完结|完结)\]/)?.[1]?.replace(/^完结$/, '已完结') ?? null,
    updated: detail.match(/更新：([\d/: ]+)/)?.[1].trim() ?? null,
    synopsis: $('.summary-content .introduce').text().trim(),
    tags: $('.tag-list .text').toArray().map(node => clean($(node).text())),
    catalogUrl: url + 'MainIndex/' };
}

export function searchTerms(query) {
  const key = normalize(query);
  const fragments = query.split(/(?:不只是|不是|你的|您的|\s+|[\p{P}])/u).map(normalize)
    .filter(part => part.length >= 2).sort((a, b) => b.length - a.length);
  return [...new Set([query.trim(), ...fragments,
    ...(key.length >= 8 ? [key.slice(0, 4), key.slice(-4)] : [])])].slice(0, 5);
}

export async function siteSearch(term) {
  const url = 'https://s.sfacg.com/?' + new URLSearchParams({ Key: term, S: '1', SS: '0' });
  const $ = await html(url);
  if (!$('body').text().includes('搜索结果')) throw new Error('站内搜索页格式无法识别');
  return $('a[id*="ResultList_LinkInfo"][href]').toArray().flatMap(node => {
    const a = $(node);
    const id = linkedId(a.attr('href'));
    if (!id) return [];
    const row = a.closest('li');
    return [{ id, url: bookUrl(id), title: clean(a.text()),
      author: clean(row.text().match(/综合信息：\s*([^/\r\n]+)/)?.[1] ?? ''),
      synopsis: synopsis($, row), source: url }];
  });
}

export function rank(book, query, mode) {
  if (!query) return { score: 1, match: 'browse' };
  const key = normalize(query);
  const title = normalize(book.title);
  const author = normalize(book.author ?? '');
  if (!key) return { score: 0, match: 'none' };
  if (mode !== 'description') {
    if (title === key) return { score: 100, match: 'exact_title' };
    if (author === key) return { score: 95, match: 'exact_author' };
    if (title.includes(key)) return { score: 90, match: 'title_fragment' };
    if (author.includes(key)) return { score: 85, match: 'author_fragment' };
    if (key.length >= 4) {
      const pairs = new Set(Array.from({ length: key.length - 1 }, (_, i) => key.slice(i, i + 2)));
      const overlap = [...pairs].filter(pair => title.includes(pair)).length / pairs.size;
      if (overlap >= 0.45) return { score: 50 + overlap * 25, match: 'fuzzy_title' };
    }
  }
  if (mode !== 'title') {
    const haystack = normalize([book.title, book.category, book.synopsis, ...(book.tags ?? [])].join(' '));
    const terms = searchTerms(query).map(normalize).filter(Boolean);
    const hits = terms.filter(term => haystack.includes(term)).length;
    if (hits) return { score: 10 + 20 * hits / terms.length, match: 'description_keyword' };
  }
  return { score: 0, match: 'none' };
}

export async function chapters(id) {
  const url = bookUrl(id) + 'MainIndex/';
  const $ = await html(url);
  const entries = [];
  const seen = new Set();
  $('.story-catalog').each((_, node) => {
    const volume = $(node);
    volume.find('.catalog-list a[href]').each((_, link) => {
      const a = $(link);
      const target = new URL(a.attr('href'), origin);
      const match = /^\/Novel\/(\d+)\/(\d+)\/(\d+)\/?$/i.exec(target.pathname);
      if (target.hostname !== 'book.sfacg.com' || match?.[1] !== id || seen.has(match[3])) return;
      seen.add(match[3]);
      const lock = a.add(a.parent()).is('[class*="vip" i], [class*="lock" i]') ||
        a.find('[class*="vip" i], [class*="lock" i]').length > 0;
      entries.push({ chapterId: match[3], volumeId: match[2], volume: clean(volume.find('.catalog-title').text()),
        title: clean(a.attr('title') || a.text()), order: entries.length + 1,
        url: bookUrl(id) + match[2] + '/' + match[3] + '/', access: lock ? 'restricted' : 'unverified' });
    });
  });
  if (!entries.length) throw new Error('未识别到公开目录中的章节链接');
  return { url, entries };
}

export async function readChapter(id, chapterId, offset, limit) {
  const { entries } = await chapters(id);
  const entry = entries.find(item => item.chapterId === chapterId);
  if (!entry) return { status: 'not_in_catalog', id, chapterId };
  if (entry.access === 'restricted') return { ...entry, status: 'restricted' };
  let $;
  try {
    $ = await html(entry.url);
  } catch (error) {
    return { ...entry, status: 'unavailable', reason: error.message };
  }
  const body = $('#ChapterBody');
  if (/订阅后阅读|购买本章|您尚未订阅|VIP章节.*登录/.test($('#article').text())) {
    return { ...entry, status: 'restricted' };
  }
  body.find('script, style, noscript').remove();
  body.find('br').replaceWith('\n');
  const paragraphs = body.find('p').toArray();
  const content = paragraphs.length ? paragraphs.map(node => $(node).text().trim()).filter(Boolean).join('\n\n') : body.text().trim();
  if (!content) return { ...entry, status: 'unavailable', reason: '未识别到正文' };
  const characters = Array.from(content);
  if (offset > characters.length) return { ...entry, status: 'invalid_offset', totalCharacters: characters.length };
  const end = Math.min(offset + limit, characters.length);
  return { ...entry, access: 'public', status: 'ok', content: characters.slice(offset, end).join(''),
    range: { start: offset, end, totalCharacters: characters.length },
    nextOffset: end < characters.length ? end : null };
}
