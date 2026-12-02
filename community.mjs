import { load } from 'cheerio';
import { bookUrl, chapters, html, origin, request } from './source.mjs';

function endpoint(operation) {
  return new URL('/ajax/ashx/Common.ashx?op=' + operation, origin);
}

async function result(url, options) {
  const data = await request(url, JSON.parse, options);
  if (Number(data?.status) !== 200) throw new Error('社区数据接口返回异常状态');
  return data;
}

function plainText(markup) {
  const $ = load(String(markup ?? ''), {}, false);
  $('script, style, noscript').remove();
  $('br').replaceWith('\n');
  return $.root().text().trim();
}

export async function listComments({ id, kind, sort, page, limit }) {
  const url = endpoint('getcmtlist');
  for (const [key, value] of Object.entries({
    nid: id, pi: page - 1, ps: limit, ctype: kind, len: kind === 'long' ? 500 : 200,
    so: sort === 'latest' ? 'addtime' : 'usenum'
  })) url.searchParams.set(key, value);
  const data = await result(url);
  if (!Array.isArray(data.Cmts)) throw new Error('未识别到评论列表');
  const announcement = data.Cmts.find(row => Number(row.CommentID) === 0 && /维护/.test(row.Content));
  const comments = data.Cmts.filter(row => Number(row.CommentID) > 0).map(row => ({
    commentId: String(row.CommentID), title: plainText(row.Title), author: plainText(row.DisplayName),
    content: plainText(row.Content), createdAt: row.CreateTime ?? null, likes: row.UsefulNum ?? null,
    replies: row.ReplyNum ?? null, rating: row.Point ?? null, url: origin + '/cmt/' + row.CommentID + '/'
  }));
  return { id, kind, sort, page, source: url.href, status: announcement ? 'maintenance' : 'ok',
    announcement: announcement ? plainText(announcement.Content) : null, comments,
    nextPage: !announcement && comments.length >= limit ? page + 1 : null };
}

export async function getComment({ id, commentId, offset, limit }) {
  const url = origin + '/cmt/' + commentId + '/';
  const $ = await html(url);
  const novelLink = $('.content_comment a[id$="NovelLink"]').attr('href');
  if (!novelLink || new URL(novelLink, origin).pathname.toLowerCase() !== new URL(bookUrl(id)).pathname.toLowerCase()) {
    throw new Error('未找到属于该作品的公开评论详情');
  }
  const title = $('.content_left2 .content_title').first().text().trim();
  const body = plainText($('#ReplyBody').html());
  if (!body) throw new Error('未识别到评论正文');
  const characters = Array.from(body);
  const end = Math.min(offset + limit, characters.length);
  const metadata = $('#ReplyBody').parent();
  const createdAt = metadata.text().match(/\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}:\d{2}/)?.[0] ?? null;
  if (offset > characters.length) return { id, commentId, url, status: 'invalid_offset', totalCharacters: characters.length };
  return { id, commentId, url, title, createdAt, status: 'ok', content: characters.slice(offset, end).join(''),
    range: { start: offset, end, totalCharacters: characters.length },
    nextOffset: end < characters.length ? end : null };
}

async function support(id, operation, field) {
  const url = endpoint(operation);
  const data = await result(url, { method: 'POST', body: new URLSearchParams({ nid: id }),
    headers: { Referer: bookUrl(id), 'X-Requested-With': 'XMLHttpRequest' } });
  if (!data[field] || typeof data[field] !== 'object') throw new Error('未识别到公开支持数据');
  return { data: data[field], source: url.href };
}

function records(rows, field, limit) {
  return (Array.isArray(rows) ? rows : []).slice(0, limit).map(row => ({
    nickname: plainText(row.NickName), [field]: row.VoteNum ?? null, date: row.VoteTime ?? null
  }));
}

export async function getRewards({ id, limit }) {
  const { data, source } = await support(id, 'bonusinfo', 'bonus');
  return { id, source, title: plainText(data.NovelName), monthlyRewardCount: data.OfferTimes ?? null,
    monthlyRank: data.Rank ?? null, highestSingleReward: data.TopOfferUser ?
      { nickname: plainText(data.TopOfferUser), fireTickets: data.TopOffer ?? null } : null,
    topSupporters: (Array.isArray(data.Customs) ? data.Customs : []).slice(0, limit).map(row => ({
      nickname: plainText(row.NickName), totalFireTickets: row.TotalOffer ?? null, fanPoints: row.FansPoint ?? null
    })),
    recentRewards: records(data.VoteLogs, 'fireTickets', limit) };
}

export async function getMonthlyTickets({ id, limit }) {
  const { data, source } = await support(id, 'ticketinfo', 'tickets');
  return { id, source, title: plainText(data.NovelName), monthlyTickets: data.TicketNum ?? null,
    monthlyRank: data.Rank ?? null, recentVotes: records(data.VoteLogs, 'tickets', limit) };
}

export async function paragraphComments({ id, chapterId }) {
  const { url, entries } = await chapters(id);
  const chapter = entries.find(entry => entry.chapterId === chapterId);
  if (!chapter) return { id, chapterId, source: url, status: 'not_in_catalog' };
  return { id, chapterId, source: chapter.url, status: 'unavailable',
    reason: 'SF 公开网页段评来源尚未验证' };
}
