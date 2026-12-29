import { publicUrl } from "../shared/content-plan.js";

export const HN = "https://hn.algolia.com";

export async function searchNews({ searchKey, trend, direction, end, hours, signal, onRequest }) {
  const start = end - hours * 3600000;
  onRequest();
  if (searchKey) return events(await newsSearch({ start, end, direction, signal, searchKey }));
  const params = new URLSearchParams({
    query: direction,
    tags: "story",
    hitsPerPage: 30,
    numericFilters: "created_at_i>=" + Math.ceil(start / 1000) + ",created_at_i<=" + Math.floor(end / 1000)
  });
  const response = await fetch(HN + "/api/v1/search_by_date?" + params, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    credentials: "omit",
    redirect: "error"
  });
  if (!response.ok) throw new Error();
  const { hits } = await response.json();
  const sources = events(
    hits
      .filter(
        (hit) =>
          hit &&
          !isRepost(hit, start) &&
          typeof hit.title === "string" &&
          hit.title.trim() &&
          Date.parse(hit.created_at) >= start &&
          Date.parse(hit.created_at) <= end &&
          /^\d+$/.test(hit.objectID)
      )
      .map((hit, i) => ({
        key: "S" + (i + 1),
        story: hit.objectID,
        title: hit.title,
        url: publicUrl(hit.url) || "https://news.ycombinator.com/item?id=" + hit.objectID,
        site: "Hacker News",
        excerpt: hit.title,
        dateLabel: "讨论发布",
        date: hit.created_at,
        retrieved: new Date(end).toISOString()
      }))
  );
  if (trend) {
    await Promise.all(
      sources.slice(0, 5).map(async (source) => {
        const duration = Math.floor((end - Date.parse(source.date)) / 7200000);
        if (!duration) return;
        const mid = end - duration * 3600000;
        const from = mid - duration * 3600000;
        const count = async (a, b) => {
          const params = new URLSearchParams({
            tags: "comment,story_" + source.story,
            hitsPerPage: 1,
            numericFilters: "created_at_i>=" + Math.ceil(a / 1000) + ",created_at_i<" + Math.ceil(b / 1000)
          });
          onRequest();
          const res = await fetch(HN + "/api/v1/search?" + params, {
            credentials: "omit",
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
          });
          if (!res.ok) return;
          const data = await res.json();
          if (data.exhaustiveNbHits && Number.isSafeInteger(data.nbHits) && data.nbHits >= 0) return data.nbHits;
        };
        const [before, after] = await Promise.all([count(from, mid), count(mid, end)]).catch(() => []);
        if (before != null && after != null)
          source.trend = {
            hours: duration,
            before,
            after,
            range: new Date(from).toISOString() + " 至 " + new Date(end).toISOString()
          };
      })
    );
  }
  return sources;
}

function isRepost(hit, start) {
  const year = new Date(start).getUTCFullYear();
  const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
  const text = (hit.title + " " + hit.url).replace(/\/(20\d\d)\/([a-z]{3,9})\/(\d{1,2})\//gi, (full, y, m, d) =>
    months.includes(m.slice(0, 3).toLowerCase())
      ? "/" +
        y +
        "/" +
        String(months.indexOf(m.slice(0, 3).toLowerCase()) + 1).padStart(2, "0") +
        "/" +
        d.padStart(2, "0") +
        "/"
      : full
  );
  if (/转载|回顾|repost/i.test(hit.title)) return true;
  for (const m of text.matchAll(/[(（/](19\d\d|20\d\d)(?:[/-](\d\d)[/-](\d\d))?/g)) {
    if (+m[1] < year || (m[3] && Date.UTC(+m[1], +m[2] - 1, +m[3] + 1) <= start)) return true;
  }
  return false;
}

function events(rows) {
  const groups = [];
  for (const row of rows) {
    const url = new URL(row.url);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|ref$|fbclid$)/i.test(key)) url.searchParams.delete(key);
    const name = row.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    if (groups.some((g) => g.links.some((l) => l.canonical === url.href))) continue;
    const group = groups.find((g) => name && g.name === name);
    const copy = { ...row, canonical: url.href };
    if (group) group.links.push(copy);
    else groups.push({ ...row, key: "S" + (groups.length + 1), name, links: [copy] });
  }
  return groups;
}

export const NEWS = "https://api.tavily.com";
const day = (time) => new Date(time).toISOString().slice(0, 10);

// 只将有明确年月日和事件描述的摘要用作证据。网页更新时间本身不足以确认发生时间。
function eventDate(excerpt, start, end) {
  for (const match of excerpt.matchAll(/(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})日?([^。！？\n]{0,60})/g)) {
    const [, year, month, date, action] = match;
    if (
      !/宣布|发布|推出|上线|开放|更新|落地|开幕|启动|新增|举办|生效|launched|released/i.test(action) ||
      /转载|回顾|将于|计划于/.test(action)
    )
      continue;
    const stamp = [year, month.padStart(2, "0"), date.padStart(2, "0")].join("-");
    const ms = Date.parse(stamp);
    if (ms >= start && ms <= end && day(ms) === stamp) return stamp;
  }
  return null;
}

async function newsSearch({ start, end, direction, signal, searchKey }) {
  const res = await fetch(NEWS + "/search", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + searchKey },
    body: JSON.stringify({
      query: direction,
      topic: "news",
      start_date: day(start),
      end_date: day(end + 86400000),
      include_published_date: true,
      max_results: 15
    })
  });
  if (!res.ok) throw new Error();
  const { results } = await res.json();
  const sources = [];
  for (const hit of results) {
    const url = publicUrl(hit?.url);
    const published = Date.parse(hit?.published_date);
    if (!url || !hit.title || !(published >= start && published <= end)) continue;
    const excerpt = String(hit.content || "").slice(0, 550);
    const time = eventDate(excerpt, start, published);
    if (!time) continue;
    sources.push({
      key: "S" + (sources.length + 1),
      url,
      site: new URL(url).hostname,
      title: String(hit.title),
      excerpt,
      dateLabel: "事件日期",
      date: time + " · 网页发布 " + new Date(published).toISOString(),
      retrieved: new Date(end).toISOString()
    });
  }
  return sources;
}
