/**
 * Anyee Notion Worker — Cloudflare replacement
 * Required secret: NOTION_TOKEN
 * Configure the IDs/property names in Worker Variables (wrangler.toml values below
 * are also used as defaults when the variables are present).
 *
 * Widget contracts:
 * GET /public/api/quotes
 *   { ok, items:[{id,quote,work,role,image,notionUrl,createdTime}] }
 * GET /public/api/journal-photos
 *   { ok, items:[{id,pageId,title,alt,image,notionUrl}] }
 * GET /public/image/{notionPageId}
 * GET /public/journal-image/{notionImageBlockId}
 */

const CFG = {
  notionVersion: "2025-09-03",
  quoteDataSource: "27f481e6-bf6e-8104-89c7-000b77108455",
  journalDataSource: "431481e6-bf6e-8099-bbab-000b2b9c87c5",
  quote: "句子",
  work: "剧名",
  role: "角色",
  image: "配图",
  journalTitle: "名称",
  journalRelation: "🏰 阅读计划",
  jsonCacheSeconds: 20,
  imageCacheSeconds: 240,
  maxQuotePages: 20,
  maxJournalPages: 20,
  maxBlockPages: 10,
  maxNestedDepth: 3
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function response(body, status = 200, headers = {}) {
  const h = new Headers(CORS);
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(headers)) h.set(k, v);
  return new Response(JSON.stringify(body), { status, headers: h });
}

function corsResponse(res) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

function getConfig(env) {
  return {
    notionVersion: env.NOTION_VERSION || CFG.notionVersion,
    quoteDataSource: env.NOTION_DATA_SOURCE_ID || CFG.quoteDataSource,
    journalDataSource: env.JOURNAL_DATA_SOURCE_ID || CFG.journalDataSource,
    quote: env.QUOTE_PROPERTY || CFG.quote,
    work: env.WORK_PROPERTY || CFG.work,
    role: env.ROLE_PROPERTY || CFG.role,
    image: env.IMAGE_PROPERTY || CFG.image,
    journalTitle: env.JOURNAL_TITLE_PROPERTY || CFG.journalTitle,
    journalRelation: env.JOURNAL_BOOK_RELATION_PROPERTY || CFG.journalRelation
  };
}

function notionHeaders(env) {
  return {
    Authorization: "Bearer " + env.NOTION_TOKEN,
    "Notion-Version": getConfig(env).notionVersion,
    "Content-Type": "application/json"
  };
}

async function notion(url, env, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { ...notionHeaders(env), ...(init.headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || "Notion API request failed");
    err.status = res.status;
    err.code = data.code || "notion_api_error";
    err.details = data;
    throw err;
  }
  return data;
}

function textFromRich(value) {
  if (!Array.isArray(value)) return "";
  return value.map(x => x?.plain_text || x?.text?.content || "").join("");
}

function readText(prop) {
  if (!prop) return "";
  if (Array.isArray(prop.title)) return textFromRich(prop.title);
  if (Array.isArray(prop.rich_text)) return textFromRich(prop.rich_text);
  if (typeof prop.title === "string") return prop.title;
  if (typeof prop.rich_text === "string") return prop.rich_text;
  return "";
}

function readValue(prop) {
  if (!prop) return "";
  if (Array.isArray(prop.title)) return textFromRich(prop.title);
  if (Array.isArray(prop.rich_text)) return textFromRich(prop.rich_text);
  if (prop.select?.name) return prop.select.name;
  if (Array.isArray(prop.multi_select)) return prop.multi_select.map(x => x?.name).filter(Boolean).join("、");
  if (prop.status?.name) return prop.status.name;
  if (typeof prop.number === "number") return String(prop.number);
  if (typeof prop.checkbox === "boolean") return prop.checkbox ? "是" : "否";
  if (typeof prop.url === "string") return prop.url;
  if (typeof prop.email === "string") return prop.email;
  if (typeof prop.phone_number === "string") return prop.phone_number;
  if (prop.formula) {
    const f = prop.formula;
    if (typeof f.string === "string") return f.string;
    if (typeof f.number === "number") return String(f.number);
    if (typeof f.boolean === "boolean") return f.boolean ? "是" : "否";
    if (f.date?.start) return f.date.start;
  }
  return readText(prop);
}

function propValue(properties, name, schema) {
  if (!properties) return undefined;
  if (properties[name]) return properties[name];
  const id = schema?.[name]?.id;
  return id ? properties[id] : undefined;
}

function getFileUrl(fileLike) {
  if (!fileLike) return "";
  if (typeof fileLike === "string") return /^https:\/\//i.test(fileLike) ? fileLike : "";
  if (Array.isArray(fileLike)) {
    for (const item of fileLike) {
      const u = getFileUrl(item);
      if (u) return u;
    }
    return "";
  }
  if (fileLike.type === "file" && fileLike.file?.url) return fileLike.file.url;
  if (fileLike.type === "external" && fileLike.external?.url) return fileLike.external.url;
  if (fileLike.file?.url) return fileLike.file.url;
  if (fileLike.external?.url) return fileLike.external.url;
  if (fileLike.url && /^https:\/\//i.test(fileLike.url)) return fileLike.url;
  return "";
}

function imagePropertyUrl(prop) {
  if (!prop) return "";
  return getFileUrl(prop.files || prop.file || prop);
}

function allowedNotionFileUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return host === "amazonaws.com" ||
      host.endsWith(".amazonaws.com") ||
      host === "notion.so" ||
      host.endsWith(".notion.so") ||
      host === "notion-static.com" ||
      host.endsWith(".notion-static.com");
  } catch {
    return false;
  }
}

function absoluteWorkerUrl(origin, path, id) {
  return origin + path + encodeURIComponent(id);
}

async function getDataSourceSchema(id, env) {
  return notion("https://api.notion.com/v1/data_sources/" + encodeURIComponent(id), env);
}

async function queryDataSource(id, env, maxPages) {
  const all = [];
  let cursor = null;
  let hasMore = true;
  let count = 0;
  while (hasMore && count < maxPages) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const result = await notion(
      "https://api.notion.com/v1/data_sources/" + encodeURIComponent(id) + "/query",
      env,
      { method: "POST", body: JSON.stringify(body) }
    );
    all.push(...(result.results || []));
    hasMore = Boolean(result.has_more && result.next_cursor);
    cursor = result.next_cursor || null;
    count++;
  }
  return { pages: all, truncated: hasMore };
}

async function getQuotes(env, origin) {
  const c = getConfig(env);
  const schema = await getDataSourceSchema(c.quoteDataSource, env);
  const result = await queryDataSource(c.quoteDataSource, env, CFG.maxQuotePages);
  const items = [];

  for (const page of result.pages) {
    const props = page.properties || {};
    const quote = readText(propValue(props, c.quote, schema.properties));
    if (!quote.trim()) continue;

    const imageUrl = imagePropertyUrl(propValue(props, c.image, schema.properties));
    items.push({
      id: page.id,
      quote,
      work: readText(propValue(props, c.work, schema.properties)) || readValue(propValue(props, c.work, schema.properties)),
      role: readValue(propValue(props, c.role, schema.properties)),
      image: imageUrl ? absoluteWorkerUrl(origin, "/public/image/", page.id) : "",
      notionUrl: page.url || "",
      createdTime: page.created_time || ""
    });
  }

  return { items, truncated: result.truncated };
}

async function getPageTitle(pageId, env) {
  const page = await notion("https://api.notion.com/v1/pages/" + encodeURIComponent(pageId), env);
  for (const prop of Object.values(page.properties || {})) {
    if (prop?.type === "title" || Array.isArray(prop?.title)) {
      const value = readText(prop);
      if (value) return value;
    }
  }
  return "";
}

async function getBlockChildren(blockId, env) {
  const blocks = [];
  let cursor = null;
  let hasMore = true;
  let pages = 0;
  while (hasMore && pages < CFG.maxBlockPages) {
    const u = new URL("https://api.notion.com/v1/blocks/" + encodeURIComponent(blockId) + "/children");
    u.searchParams.set("page_size", "100");
    if (cursor) u.searchParams.set("start_cursor", cursor);
    const data = await notion(u.toString(), env);
    blocks.push(...(data.results || []));
    hasMore = Boolean(data.has_more && data.next_cursor);
    cursor = data.next_cursor || null;
    pages++;
  }
  return blocks;
}

async function collectImages(blocks, pageId, title, pageUrl, env, origin, depth = 0, output = []) {
  for (const block of blocks) {
    if (block.type === "image" && block.image) {
      const raw = getFileUrl(block.image);
      if (raw && allowedNotionFileUrl(raw)) {
        output.push({
          id: block.id,
          pageId,
          title: title || "札记照片",
          alt: textFromRich(block.image.caption || []),
          image: absoluteWorkerUrl(origin, "/public/journal-image/", block.id),
          notionUrl: pageUrl || ""
        });
      }
    }
    if (depth < CFG.maxNestedDepth && block.has_children) {
      const children = await getBlockChildren(block.id, env);
      await collectImages(children, pageId, title, pageUrl, env, origin, depth + 1, output);
    }
  }
  return output;
}

async function getJournalPhotos(env, origin) {
  const c = getConfig(env);
  const schema = await getDataSourceSchema(c.journalDataSource, env);
  const result = await queryDataSource(c.journalDataSource, env, CFG.maxJournalPages);
  const items = [];
  const titleCache = new Map();

  for (const page of result.pages) {
    const props = page.properties || {};
    const entryTitle = readText(propValue(props, c.journalTitle, schema.properties));
    const relation = propValue(props, c.journalRelation, schema.properties);
    const relationIds = Array.isArray(relation?.relation)
      ? relation.relation.map(x => x?.id).filter(Boolean)
      : [];

    let displayTitle = entryTitle;
    if (relationIds.length) {
      const bookId = relationIds[0];
      if (!titleCache.has(bookId)) {
        try {
          titleCache.set(bookId, await getPageTitle(bookId, env));
        } catch {
          titleCache.set(bookId, "");
        }
      }
      displayTitle = titleCache.get(bookId) || entryTitle;
    }

    const blocks = await getBlockChildren(page.id, env);
    const found = await collectImages(blocks, page.id, displayTitle, page.url, env, origin);
    items.push(...found);
  }

  return { items, truncated: result.truncated };
}

async function cacheJson(request, keySuffix, seconds, makeResponse) {
  const cache = caches.default;
  const key = new Request(new URL("/__anyee_cache/" + keySuffix, request.url), { method: "GET" });
  const cached = await cache.match(key);
  if (cached) return corsResponse(cached);
  const fresh = await makeResponse();
  if (fresh.ok) {
    const clone = fresh.clone();
    clone.headers.set("Cache-Control", "public, max-age=" + seconds);
    await cache.put(key, clone);
  }
  return corsResponse(fresh);
}

function imageMime(bytes, header) {
  const b = new Uint8Array(bytes);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && String.fromCharCode(...b.slice(0, 3)) === "GIF") return "image/gif";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  if (b.length >= 12 && String.fromCharCode(...b.slice(4, 8)) === "ftyp") return "image/avif";
  const type = String(header || "").split(";")[0].trim().toLowerCase();
  return ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(type) ? type : "";
}

async function serveImage(request, env, id, kind) {
  const isJournal = kind === "journal";
  const cacheKey = new Request(new URL("/__anyee_img/" + kind + "/" + id, request.url));
  const cached = await caches.default.match(cacheKey);
  if (cached) return corsResponse(cached);

  let rawUrl = "";
  if (isJournal) {
    const block = await notion("https://api.notion.com/v1/blocks/" + encodeURIComponent(id), env);
    if (block.type !== "image" || !block.image) return response({ error: "image_not_found" }, 404);
    rawUrl = getFileUrl(block.image);
  } else {
    const c = getConfig(env);
    const page = await notion("https://api.notion.com/v1/pages/" + encodeURIComponent(id), env);
    const schema = await getDataSourceSchema(c.quoteDataSource, env);
    rawUrl = imagePropertyUrl(propValue(page.properties || {}, c.image, schema.properties));
  }

  if (!rawUrl || !allowedNotionFileUrl(rawUrl)) return response({ error: "image_not_found", message: "Notion 中没有可用的图片文件，或图片来源不在允许范围内。" }, 404);

  const upstream = await fetch(rawUrl, { redirect: "follow" });
  if (!upstream.ok) return response({ error: "image_upstream_failed", upstreamStatus: upstream.status }, 502);
  const bytes = await upstream.arrayBuffer();
  const mime = imageMime(bytes, upstream.headers.get("Content-Type"));
  if (!mime) return response({ error: "unsupported_image_type" }, 415);

  const out = new Response(bytes, {
    status: 200,
    headers: {
      ...CORS,
      "Content-Type": mime,
      "Cache-Control": "public, max-age=" + CFG.imageCacheSeconds,
      "X-Content-Type-Options": "nosniff"
    }
  });
  await caches.default.put(cacheKey, out.clone());
  return out;
}

function errorPayload(error, endpoint) {
  return response({
    ok: false,
    error: endpoint + "_failed",
    message: error?.message || "Worker request failed",
    upstreamStatus: error?.status || null,
    code: error?.code || "unknown",
    detail: error?.details?.message || ""
  }, 502);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET" && request.method !== "HEAD") {
      return response({ error: "method_not_allowed" }, 405);
    }

    try {
      if (url.pathname === "/healthz") {
        const c = getConfig(env);
        return response({
          ok: true,
          worker: "anyee-notion-widget",
          notionTokenConfigured: Boolean(env.NOTION_TOKEN),
          quoteDataSourceConfigured: Boolean(c.quoteDataSource),
          journalDataSourceConfigured: Boolean(c.journalDataSource),
          notionVersion: c.notionVersion,
          endpoints: [
            "/public/api/quotes",
            "/public/api/journal-photos",
            "/public/image/{pageId}",
            "/public/journal-image/{blockId}"
          ]
        });
      }

      if (!env.NOTION_TOKEN) {
        return response({ ok: false, error: "not_configured", message: "请在 Cloudflare Worker Secrets 中配置 NOTION_TOKEN。" }, 503);
      }

      if (url.pathname === "/public/api/quotes") {
        return await cacheJson(request, "quotes_v2", CFG.jsonCacheSeconds, async () => {
          const data = await getQuotes(env, url.origin);
          return response({
            ok: true,
            source: "notion",
            dataSourceName: "台词𝑳𝒊𝒏𝒆𝒔",
            count: data.items.length,
            truncated: data.truncated,
            retrievedAt: new Date().toISOString(),
            items: data.items
          }, 200);
        }).catch(error => errorPayload(error, "quotes"));
      }

      if (url.pathname === "/public/api/journal-photos") {
        return await cacheJson(request, "journal_photos_v2", CFG.jsonCacheSeconds, async () => {
          const data = await getJournalPhotos(env, url.origin);
          return response({
            ok: true,
            source: "notion",
            dataSourceName: "札记·𝑸𝒖𝒐𝒕𝒆",
            count: data.items.length,
            truncated: data.truncated,
            retrievedAt: new Date().toISOString(),
            items: data.items
          }, 200);
        }).catch(error => errorPayload(error, "journal_photos"));
      }

      const journalMatch = url.pathname.match(/^\/public\/journal-image\/([0-9a-f-]{32,36})$/i);
      if (journalMatch) return await serveImage(request, env, journalMatch[1], "journal").catch(error => errorPayload(error, "journal_image"));

      const quoteMatch = url.pathname.match(/^\/public\/image\/([0-9a-f-]{32,36})$/i);
      if (quoteMatch) return await serveImage(request, env, quoteMatch[1], "quote").catch(error => errorPayload(error, "quote_image"));

      return response({ error: "not_found", path: url.pathname }, 404);
    } catch (error) {
      return errorPayload(error, "worker");
    }
  }
};