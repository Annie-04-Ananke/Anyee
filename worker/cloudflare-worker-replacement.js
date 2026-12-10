/**
 * ANYEE — Notion widgets Worker
 * Routes:
 *   GET /public/api/quotes
 *   GET /public/api/journal-photos
 *   GET /public/image/{pageId}
 *   GET /public/journal-image/{blockId}
 *   GET /public/journal-file/{pageId}
 * Required Secret: NOTION_TOKEN
 */
const C = {
  version: "2025-09-03",
  quoteId: "27f481e6-bf6e-8104-89c7-000b77108455",
  journalId: "431481e6-bf6e-8099-bbab-000b2b9c87c5",
  quoteName: "台词𝑳𝒊𝒏𝒆𝒔",
  journalName: "𝑸𝒖𝒐𝒕𝒆",
  quote: { text: "句子", work: "剧名", role: "角色", image: "配图" },
  journal: { title: "名称", relation: "🏰 阅读计划", image: "图片", caption: "图片说明" },
  jsonTtl: 10,
  imageTtl: 180,
  maxPages: 30,
  maxBlockPages: 10,
  maxDepth: 6
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Accept, Content-Type, Origin, X-Requested-With, Cache-Control, Pragma",
  "Access-Control-Expose-Headers": "Content-Type, Cache-Control, X-Content-Type-Options",
  "Access-Control-Max-Age": "86400",
  "Access-Control-Allow-Private-Network": "true",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Vary": "Origin"
};

function json(data, status = 200, ttl = 0) {
  const headers = new Headers(CORS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", ttl ? "public, max-age=" + ttl : "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}

function cors(response) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function errorResponse(error, route) {
  return json({
    ok: false,
    error: route + "_failed",
    message: error?.message || "Worker 执行失败",
    code: error?.code || "unknown",
    upstreamStatus: error?.status || null
  }, 502);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function notion(url, env, init = {}) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        ...init,
        headers: {
          Authorization: "Bearer " + env.NOTION_TOKEN,
          "Notion-Version": C.version,
          "Content-Type": "application/json",
          ...(init.headers || {})
        }
      });
    } catch (e) {
      last = e;
      if (attempt < 2) { await sleep(250 * (attempt + 1)); continue; }
      throw new Error("连接 Notion API 失败：" + (e?.message || "网络请求失败"));
    }

    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    if ((response.status === 429 || response.status >= 500) && attempt < 2) {
      const retry = Number(response.headers.get("Retry-After"));
      await sleep(retry > 0 ? Math.min(3000, retry * 1000) : 250 * (2 ** attempt));
      continue;
    }
    const error = new Error(data.message || data.error || "Notion API 请求失败");
    error.status = response.status;
    error.code = data.code || "notion_api_error";
    throw error;
  }
  throw last || new Error("Notion API 请求失败");
}

async function dataSource(id, env, preferredName) {
  try {
    const source = await notion("https://api.notion.com/v1/data_sources/" + id, env);
    return { id: source.id || id, properties: source.properties || {} };
  } catch (e) {
    if (e.status !== 404 && e.status !== 400) throw e;
  }
  const db = await notion("https://api.notion.com/v1/databases/" + id, env);
  const sources = db.data_sources || [];
  const selected = sources.find(x => String(x.name || "").includes(preferredName)) ||
    (sources.length === 1 ? sources[0] : null);
  if (!selected) throw new Error("找不到对应 Notion 数据源；请检查数据库 ID 和 Integration 读取权限。");
  const source = await notion("https://api.notion.com/v1/data_sources/" + selected.id, env);
  return { id: source.id || selected.id, properties: source.properties || {} };
}

function richText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map(x => x?.plain_text || x?.text?.content || x?.content || "").join("");
}

function prop(properties, schema, name) {
  if (properties?.[name]) return properties[name];
  const id = schema?.[name]?.id;
  if (id && properties?.[id]) return properties[id];
  const match = Object.values(properties || {}).find(x => x?.name === name);
  return match || null;
}

function plain(property) {
  if (!property) return "";
  if (property.title) return richText(property.title);
  if (property.rich_text) return richText(property.rich_text);
  if (property.text !== undefined) return richText(property.text);
  if (typeof property.select === "string") return property.select;
  if (property.select?.name) return property.select.name;
  if (property.status?.name) return property.status.name;
  if (property.multi_select) return property.multi_select.map(x => typeof x === "string" ? x : x?.name).filter(Boolean).join("、");
  if (typeof property.number === "number") return String(property.number);
  if (typeof property.url === "string") return property.url;
  if (property.formula) {
    const f = property.formula;
    return f.string ?? (typeof f.number === "number" ? String(f.number) : f.date?.start || "");
  }
  if (property.rollup) {
    const r = property.rollup;
    return typeof r.number === "number" ? String(r.number) :
      Array.isArray(r.array) ? r.array.map(plain).filter(Boolean).join("、") : r.date?.start || "";
  }
  const value = property[property.type];
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return richText(value) || value.map(x => x?.name || "").filter(Boolean).join("、");
  if (value && typeof value === "object") return value.name || value.string || value.url || "";
  return "";
}

function fileUrl(value) {
  if (!value) return "";
  if (Array.isArray(value)) {
    for (const item of value) { const url = fileUrl(item); if (url) return url; }
    return "";
  }
  if (typeof value === "string") return value.startsWith("https://") ? value : "";
  if (value.type === "file" && value.file?.url) return value.file.url;
  if (value.type === "external" && value.external?.url) return value.external.url;
  return value.file?.url || value.external?.url || value.url || "";
}

function imagePropertyUrl(property) {
  if (!property) return "";
  return fileUrl(property.files || property.file || property.external || property);
}

function safeSourceUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") ||
        h.endsWith(".internal") || h === "metadata" || h === "metadata.google.internal") return false;
    const ip = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ip) {
      const [a,b] = ip.slice(1).map(Number);
      if (a > 255 || b > 255 || a === 0 || a === 10 || a === 127 || a >= 224 ||
          (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
          (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168)) ||
          (a === 198 && (b === 18 || b === 19)) || (a === 203 && b === 0)) return false;
    }
    return !h.includes(":");
  } catch { return false; }
}

async function querySource(id, env) {
  const results = [];
  let cursor = null, pages = 0, more = true;
  while (more && pages++ < C.maxPages) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const data = await notion("https://api.notion.com/v1/data_sources/" + id + "/query", env, {
      method: "POST", body: JSON.stringify(body)
    });
    results.push(...(data.results || []));
    more = Boolean(data.has_more && data.next_cursor);
    cursor = data.next_cursor || null;
  }
  return { results, truncated: more };
}

async function pageTitle(id, env) {
  const page = await notion("https://api.notion.com/v1/pages/" + id, env);
  for (const p of Object.values(page.properties || {})) {
    if (p?.type === "title" || p?.title) {
      const value = richText(p.title || []);
      if (value) return value;
    }
  }
  return "";
}

async function readProperty(value, env, titleCache) {
  const text = plain(value);
  if (text) return text;
  if (!Array.isArray(value?.relation)) return "";
  const names = [];
  for (const item of value.relation) {
    if (!item?.id) continue;
    if (!titleCache.has(item.id)) {
      try { titleCache.set(item.id, await pageTitle(item.id, env)); }
      catch { titleCache.set(item.id, ""); }
    }
    if (titleCache.get(item.id)) names.push(titleCache.get(item.id));
  }
  return names.join("、");
}

function imageEndpoint(origin, path, id) {
  return origin + path + encodeURIComponent(id);
}

async function getQuotes(env, origin) {
  const source = await dataSource(C.quoteId, env, C.quoteName);
  const query = await querySource(source.id, env);
  const items = [], titleCache = new Map();
  for (const page of query.results) {
    const p = page.properties || {};
    const quote = await readProperty(prop(p, source.properties, C.quote.text), env, titleCache);
    if (!quote.trim()) continue;
    const work = await readProperty(prop(p, source.properties, C.quote.work), env, titleCache);
    const role = await readProperty(prop(p, source.properties, C.quote.role), env, titleCache);
    const sourceImage = imagePropertyUrl(prop(p, source.properties, C.quote.image));
    const hasImage = safeSourceUrl(sourceImage);
    items.push({
      id: page.id, quote, work, role,
      image: hasImage ? imageEndpoint(origin, "/public/image/", page.id) : "",
      imageSource: hasImage ? "quote-file" : "",
      notionUrl: page.url || ""
    });
  }
  return { items, truncated: query.truncated, sourceId: source.id };
}

async function blockChildren(id, env) {
  const results = [];
  let cursor = null, pages = 0, more = true;
  while (more && pages++ < C.maxBlockPages) {
    const url = new URL("https://api.notion.com/v1/blocks/" + id + "/children");
    url.searchParams.set("page_size", "100");
    if (cursor) url.searchParams.set("start_cursor", cursor);
    const data = await notion(url.toString(), env);
    results.push(...(data.results || []));
    more = Boolean(data.has_more && data.next_cursor);
    cursor = data.next_cursor || null;
  }
  return results;
}

async function collectPhotos(blocks, page, title, env, origin, depth = 0, output = []) {
  for (const block of blocks) {
    if (block.type === "image" && block.image) {
      const source = fileUrl(block.image);
      if (safeSourceUrl(source)) output.push({
        id: block.id,
        pageId: page.id,
        title: title || "札记照片",
        alt: richText(block.image.caption || []),
        image: imageEndpoint(origin, "/public/journal-image/", block.id),
        imageSource: "journal-block",
        notionUrl: page.url || ""
      });
    }
    if (block.has_children && depth < C.maxDepth) {
      const children = await blockChildren(block.id, env);
      await collectPhotos(children, page, title, env, origin, depth + 1, output);
    }
  }
  return output;
}

async function getJournalPhotos(env, origin) {
  const source = await dataSource(C.journalId, env, C.journalName);
  const query = await querySource(source.id, env);
  const items = [], titleCache = new Map();
  for (const page of query.results) {
    const p = page.properties || {};
    const entryTitle = await readProperty(prop(p, source.properties, C.journal.title), env, titleCache);
    const relation = prop(p, source.properties, C.journal.relation);
    let title = entryTitle;
    const bookId = relation?.relation?.[0]?.id;
    if (bookId) {
      if (!titleCache.has(bookId)) {
        try { titleCache.set(bookId, await pageTitle(bookId, env)); }
        catch { titleCache.set(bookId, ""); }
      }
      title = titleCache.get(bookId) || entryTitle;
    }

    // 兼容页面「图片」属性；当前主要照片来源仍是札记页面正文 image block。
    const propertyImage = imagePropertyUrl(prop(p, source.properties, C.journal.image));
    if (safeSourceUrl(propertyImage)) items.push({
      id: page.id, pageId: page.id,
      title: title || "札记照片",
      alt: await readProperty(prop(p, source.properties, C.journal.caption), env, titleCache),
      image: imageEndpoint(origin, "/public/journal-file/", page.id),
      imageSource: "journal-file",
      notionUrl: page.url || ""
    });

    const blocks = await blockChildren(page.id, env);
    items.push(...await collectPhotos(blocks, page, title, env, origin));
  }
  return { items, truncated: query.truncated, sourceId: source.id };
}

function imageType(bytes, header, sourceUrl) {
  const b = new Uint8Array(bytes);
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (String.fromCharCode(...b.slice(0, 3)) === "GIF") return "image/gif";
  if (String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  const type = String(header || "").split(";")[0].toLowerCase();
  if (["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(type)) return type;
  const path = new URL(sourceUrl).pathname.toLowerCase();
  if (/\.jpe?g$/.test(path)) return "image/jpeg";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".gif")) return "image/gif";
  if (path.endsWith(".avif")) return "image/avif";
  return "";
}

async function publicImage(sourceUrl) {
  let target = new URL(sourceUrl);
  for (let i = 0; i < 4; i++) {
    if (!safeSourceUrl(target.href)) throw new Error("图片地址不是安全的 HTTPS 地址。");
    const response = await fetch(target.href, { redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("Location");
      if (!next) return response;
      target = new URL(next, target);
      continue;
    }
    return response;
  }
  throw new Error("图片服务器重定向次数过多。");
}

async function imageSource(id, env, kind) {
  if (kind === "journal-block") {
    const block = await notion("https://api.notion.com/v1/blocks/" + id, env);
    return block.type === "image" ? fileUrl(block.image) : "";
  }
  const isQuote = kind === "quote-file";
  const source = await dataSource(isQuote ? C.quoteId : C.journalId, env, isQuote ? C.quoteName : C.journalName);
  const page = await notion("https://api.notion.com/v1/pages/" + id, env);
  const name = isQuote ? C.quote.image : C.journal.image;
  return imagePropertyUrl(prop(page.properties || {}, source.properties, name));
}

async function imageBytes(id, env, kind) {
  const source = await imageSource(id, env, kind);
  if (!safeSourceUrl(source)) throw new Error("Notion 图片不存在，或图片链接无效。");
  const response = await publicImage(source);
  if (!response.ok) {
    const error = new Error("图片源服务器返回 HTTP " + response.status);
    error.status = response.status;
    throw error;
  }
  const bytes = await response.arrayBuffer();
  const type = imageType(bytes, response.headers.get("Content-Type"), source);
  if (!type) throw new Error("图片源返回的内容不是支持的图片格式。");
  return { bytes, type };
}

function cacheStore() {
  try { return globalThis.caches?.default || null; } catch { return null; }
}

async function cached(request, key, ttl, create) {
  const store = cacheStore();
  const cacheKey = new Request(new URL("/__anyee_cache/" + key, request.url));
  if (store) {
    try { const hit = await store.match(cacheKey); if (hit) return cors(hit); } catch {}
  }
  const response = await create();
  if (store && response.ok) {
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "public, max-age=" + ttl);
    try {
      await store.put(cacheKey, new Response(response.clone().body, {
        status: response.status, statusText: response.statusText, headers
      }));
    } catch {}
  }
  return cors(response);
}

async function imageResponse(request, env, id, kind) {
  return cached(request, "image/" + kind + "/" + id, C.imageTtl, async () => {
    const result = await imageBytes(id, env, kind);
    return new Response(result.bytes, {
      headers: {
        ...CORS,
        "Content-Type": result.type,
        "Cache-Control": "public, max-age=" + C.imageTtl,
        "X-Content-Type-Options": "nosniff"
      }
    });
  });
}

async function checkImage(items, kind, env) {
  const item = items.find(x => x.image && x.id && (!kind || x.imageSource === kind));
  if (!item) return { ok: false, checked: false, message: "没有可抽查的图片记录。" };
  try {
    const result = await imageBytes(item.id, env, kind || item.imageSource);
    return { ok: true, checked: true, contentType: result.type, bytes: result.bytes.byteLength };
  } catch (e) {
    return { ok: false, checked: true, message: e.message, upstreamStatus: e.status || null };
  }
}

async function deepHealth(env, origin) {
  const checks = {};
  let quotes = null, photos = null;
  try {
    quotes = await getQuotes(env, origin);
    checks.quotes = {
      ok: true, count: quotes.items.length,
      workCount: quotes.items.filter(x => x.work).length,
      roleCount: quotes.items.filter(x => x.role).length,
      imageCount: quotes.items.filter(x => x.image).length
    };
  } catch (e) { checks.quotes = { ok: false, message: e.message, upstreamStatus: e.status || null }; }

  try {
    photos = await getJournalPhotos(env, origin);
    checks.journalPhotos = { ok: true, count: photos.items.length, imageCount: photos.items.length };
  } catch (e) { checks.journalPhotos = { ok: false, message: e.message, upstreamStatus: e.status || null }; }

  checks.quoteImage = quotes ? await checkImage(quotes.items, "quote-file", env) : { ok: false, checked: false };
  checks.journalImage = photos ? await checkImage(photos.items, "", env) : { ok: false, checked: false };
  checks.quoteFields = quotes ? {
    ok: quotes.items.some(x => x.work) && quotes.items.some(x => x.role),
    workCount: quotes.items.filter(x => x.work).length,
    roleCount: quotes.items.filter(x => x.role).length
  } : { ok: false };

  const ok = checks.quotes.ok && checks.journalPhotos.ok && checks.quoteFields.ok &&
    checks.quoteImage.ok && checks.journalImage.ok;
  return { ok, worker: "anyee-notion-widget", notionTokenConfigured: true, notionVersion: C.version, checks };
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET" && request.method !== "HEAD") return json({ ok: false, error: "method_not_allowed" }, 405);

  if (url.pathname === "/healthz" || url.pathname === "/health") {
    if (url.searchParams.get("deep") === "1") {
      if (!env.NOTION_TOKEN) return json({ ok: false, worker: "anyee-notion-widget", notionTokenConfigured: false, message: "请配置 NOTION_TOKEN Secret。" }, 503);
      const result = await deepHealth(env, url.origin);
      return json(result, result.ok ? 200 : 503);
    }
    return json({
      ok: true, worker: "anyee-notion-widget",
      notionTokenConfigured: Boolean(env.NOTION_TOKEN),
      notionVersion: C.version,
      endpoints: [
        "/public/api/quotes", "/public/api/journal-photos",
        "/public/image/{pageId}", "/public/journal-image/{blockId}",
        "/public/journal-file/{pageId}"
      ],
      deepCheck: "/healthz?deep=1"
    });
  }

  if (!env.NOTION_TOKEN) return json({ ok: false, error: "not_configured", message: "请在 Cloudflare Worker Secrets 中配置 NOTION_TOKEN。" }, 503);

  if (url.pathname === "/public/api/quotes") {
    try {
      return await cached(request, "quotes", C.jsonTtl, async () => {
        const data = await getQuotes(env, url.origin);
        return json({
          ok: true, source: "notion", dataSourceName: C.quoteName,
          count: data.items.length, truncated: data.truncated,
          retrievedAt: new Date().toISOString(), items: data.items
        });
      });
    } catch (e) { return errorResponse(e, "quotes"); }
  }

  if (url.pathname === "/public/api/journal-photos") {
    try {
      return await cached(request, "journal-photos", C.jsonTtl, async () => {
        const data = await getJournalPhotos(env, url.origin);
        return json({
          ok: true, source: "notion", dataSourceName: "札记·𝑸𝒖𝒐𝒕𝒆",
          count: data.items.length, truncated: data.truncated,
          retrievedAt: new Date().toISOString(), items: data.items
        });
      });
    } catch (e) { return errorResponse(e, "journal_photos"); }
  }

  const routes = [
    [/^\/public\/image\/([0-9a-f-]{32,36})$/i, "quote-file", "quote_image"],
    [/^\/public\/journal-image\/([0-9a-f-]{32,36})$/i, "journal-block", "journal_image"],
    [/^\/public\/journal-file\/([0-9a-f-]{32,36})$/i, "journal-file", "journal_file"]
  ];
  for (const [pattern, kind, label] of routes) {
    const match = url.pathname.match(pattern);
    if (match) {
      try { return await imageResponse(request, env, match[1], kind); }
      catch (e) { return errorResponse(e, label); }
    }
  }
  return json({ ok: false, error: "not_found", path: url.pathname }, 404);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (e) { return errorResponse(e, "worker"); }
  }
};
