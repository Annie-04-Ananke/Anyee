/**
 * ANYEE — Cloudflare Worker for the Notion quote and journal-photo widgets
 *
 * Required Secret:
 *   NOTION_TOKEN
 *
 * Optional Variables (defaults are already supplied below):
 *   NOTION_DATA_SOURCE_ID
 *   JOURNAL_DATA_SOURCE_ID
 *   QUOTE_PROPERTY, WORK_PROPERTY, ROLE_PROPERTY, IMAGE_PROPERTY
 *   JOURNAL_TITLE_PROPERTY, JOURNAL_BOOK_RELATION_PROPERTY
 *
 * Public routes:
 *   GET /healthz
 *   GET /public/api/quotes
 *   GET /public/api/journal-photos
 *   GET /public/image/{pageId}
 *   GET /public/journal-image/{blockId}
 */

const CONFIG = {
  notionVersion: "2025-09-03",
  quoteDataSourceId: "27f481e6-bf6e-8104-89c7-000b77108455",
  journalDataSourceId: "431481e6-bf6e-8099-bbab-000b2b9c87c5",
  quoteProperty: "句子",
  workProperty: "剧名",
  roleProperty: "角色",
  imageProperty: "配图",
  journalTitleProperty: "名称",
  journalRelationProperty: "🏰 阅读计划",
  jsonCacheSeconds: 15,
  imageCacheSeconds: 240,
  maxQuotePages: 20,
  maxJournalPages: 20,
  maxBlockPages: 10,
  maxBlockDepth: 5
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Accept, Content-Type, Origin",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function json(data, status = 200, extra = {}) {
  const headers = new Headers(CORS_HEADERS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Response(JSON.stringify(data), { status, headers });
}

function withCors(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function config(env) {
  return {
    notionVersion: env.NOTION_VERSION || CONFIG.notionVersion,
    quoteDataSourceId: env.NOTION_DATA_SOURCE_ID || CONFIG.quoteDataSourceId,
    journalDataSourceId: env.JOURNAL_DATA_SOURCE_ID || CONFIG.journalDataSourceId,
    quoteProperty: env.QUOTE_PROPERTY || CONFIG.quoteProperty,
    workProperty: env.WORK_PROPERTY || CONFIG.workProperty,
    roleProperty: env.ROLE_PROPERTY || CONFIG.roleProperty,
    imageProperty: env.IMAGE_PROPERTY || CONFIG.imageProperty,
    journalTitleProperty: env.JOURNAL_TITLE_PROPERTY || CONFIG.journalTitleProperty,
    journalRelationProperty: env.JOURNAL_BOOK_RELATION_PROPERTY || CONFIG.journalRelationProperty
  };
}

function notionHeaders(env) {
  return {
    "Authorization": "Bearer " + env.NOTION_TOKEN,
    "Notion-Version": config(env).notionVersion,
    "Content-Type": "application/json"
  };
}

async function notionRequest(url, env, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: { ...notionHeaders(env), ...(init.headers || {}) }
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(body.message || body.error || "Notion API request failed");
    error.status = response.status;
    error.code = body.code || "notion_api_error";
    error.details = body;
    throw error;
  }

  return body;
}

function richText(value) {
  if (!Array.isArray(value)) return "";
  return value.map(part => part?.plain_text || part?.text?.content || "").join("");
}

function readText(property) {
  if (!property) return "";
  if (Array.isArray(property.title)) return richText(property.title);
  if (Array.isArray(property.rich_text)) return richText(property.rich_text);
  if (typeof property.title === "string") return property.title;
  if (typeof property.rich_text === "string") return property.rich_text;
  return "";
}

function readValue(property) {
  if (!property) return "";
  if (Array.isArray(property.title)) return richText(property.title);
  if (Array.isArray(property.rich_text)) return richText(property.rich_text);
  if (property.select?.name) return property.select.name;
  if (property.status?.name) return property.status.name;
  if (Array.isArray(property.multi_select)) {
    return property.multi_select.map(item => item?.name).filter(Boolean).join("、");
  }
  if (typeof property.number === "number") return String(property.number);
  if (typeof property.checkbox === "boolean") return property.checkbox ? "是" : "否";
  if (typeof property.url === "string") return property.url;
  if (typeof property.email === "string") return property.email;
  if (typeof property.phone_number === "string") return property.phone_number;
  if (property.formula) {
    const value = property.formula;
    if (typeof value.string === "string") return value.string;
    if (typeof value.number === "number") return String(value.number);
    if (typeof value.boolean === "boolean") return value.boolean ? "是" : "否";
    if (value.date?.start) return value.date.start;
  }
  return readText(property);
}

function propertyFrom(properties, schema, name) {
  if (!properties) return undefined;
  if (properties[name]) return properties[name];
  const definition = schema?.[name];
  if (definition?.id && properties[definition.id]) return properties[definition.id];

  // A final defensive fallback for schemas where the property ID is the key.
  if (definition?.name && properties[definition.name]) return properties[definition.name];
  return undefined;
}

function fileUrl(value) {
  if (!value) return "";
  if (typeof value === "string") return /^https:\/\//i.test(value) ? value : "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = fileUrl(item);
      if (found) return found;
    }
    return "";
  }
  if (value.type === "file" && value.file?.url) return value.file.url;
  if (value.type === "external" && value.external?.url) return value.external.url;
  if (value.file?.url) return value.file.url;
  if (value.external?.url) return value.external.url;
  if (typeof value.url === "string" && /^https:\/\//i.test(value.url)) return value.url;
  return "";
}

function propertyImage(property) {
  if (!property) return "";
  return fileUrl(property.files || property.file || property);
}

function allowedFileUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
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

function workerImageUrl(origin, route, id) {
  return origin + route + encodeURIComponent(id);
}

async function getDataSource(id, env) {
  return notionRequest(
    "https://api.notion.com/v1/data_sources/" + encodeURIComponent(id),
    env
  );
}

async function queryDataSource(id, env, maxPages) {
  const results = [];
  let cursor = null;
  let hasMore = true;
  let pageCount = 0;

  while (hasMore && pageCount < maxPages) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;

    // Do not pass filter_properties here: the widgets need all configured
    // fields, and the data-source query returns the page properties together.
    const data = await notionRequest(
      "https://api.notion.com/v1/data_sources/" + encodeURIComponent(id) + "/query",
      env,
      { method: "POST", body: JSON.stringify(body) }
    );

    results.push(...(data.results || []));
    hasMore = Boolean(data.has_more && data.next_cursor);
    cursor = data.next_cursor || null;
    pageCount++;
  }

  return { results, truncated: hasMore };
}

async function getQuotes(env, origin) {
  const c = config(env);
  const schema = (await getDataSource(c.quoteDataSourceId, env)).properties || {};
  const query = await queryDataSource(c.quoteDataSourceId, env, CONFIG.maxQuotePages);
  const items = [];

  for (const page of query.results) {
    const properties = page.properties || {};
    const quoteProperty = propertyFrom(properties, schema, c.quoteProperty);
    const quote = readText(quoteProperty) || readValue(quoteProperty);
    if (!quote.trim()) continue;

    const workProperty = propertyFrom(properties, schema, c.workProperty);
    const roleProperty = propertyFrom(properties, schema, c.roleProperty);
    const imageProperty = propertyFrom(properties, schema, c.imageProperty);
    const originalImage = propertyImage(imageProperty);

    items.push({
      id: page.id,
      quote,
      work: readText(workProperty) || readValue(workProperty),
      role: readText(roleProperty) || readValue(roleProperty),
      image: originalImage
        ? workerImageUrl(origin, "/public/image/", page.id)
        : "",
      notionUrl: page.url || "",
      createdTime: page.created_time || ""
    });
  }

  return { items, truncated: query.truncated };
}

async function getPageTitle(pageId, env) {
  const page = await notionRequest(
    "https://api.notion.com/v1/pages/" + encodeURIComponent(pageId),
    env
  );

  for (const property of Object.values(page.properties || {})) {
    if (property?.type === "title" || Array.isArray(property?.title)) {
      const title = readText(property);
      if (title) return title;
    }
  }
  return "";
}

async function getBlockChildren(blockId, env) {
  const results = [];
  let cursor = null;
  let hasMore = true;
  let pageCount = 0;

  while (hasMore && pageCount < CONFIG.maxBlockPages) {
    const url = new URL(
      "https://api.notion.com/v1/blocks/" + encodeURIComponent(blockId) + "/children"
    );
    url.searchParams.set("page_size", "100");
    if (cursor) url.searchParams.set("start_cursor", cursor);

    const data = await notionRequest(url.toString(), env);
    results.push(...(data.results || []));
    hasMore = Boolean(data.has_more && data.next_cursor);
    cursor = data.next_cursor || null;
    pageCount++;
  }

  return results;
}

async function collectJournalImages(
  blocks, pageId, title, pageUrl, env, origin, depth = 0, output = []
) {
  for (const block of blocks) {
    if (block.type === "image" && block.image) {
      const source = fileUrl(block.image);
      if (source && allowedFileUrl(source)) {
        output.push({
          id: block.id,
          pageId,
          title: title || "札记照片",
          alt: richText(block.image.caption || []),
          image: workerImageUrl(origin, "/public/journal-image/", block.id),
          notionUrl: pageUrl || ""
        });
      }
    }

    if (block.has_children && depth < CONFIG.maxBlockDepth) {
      const children = await getBlockChildren(block.id, env);
      await collectJournalImages(
        children, pageId, title, pageUrl, env, origin, depth + 1, output
      );
    }
  }

  return output;
}

async function getJournalPhotos(env, origin) {
  const c = config(env);
  const schema = (await getDataSource(c.journalDataSourceId, env)).properties || {};
  const query = await queryDataSource(
    c.journalDataSourceId, env, CONFIG.maxJournalPages
  );

  const items = [];
  const bookTitleCache = new Map();

  for (const page of query.results) {
    const properties = page.properties || {};
    const titleProperty = propertyFrom(properties, schema, c.journalTitleProperty);
    const entryTitle = readText(titleProperty) || readValue(titleProperty);
    const relationProperty = propertyFrom(
      properties, schema, c.journalRelationProperty
    );
    const relatedIds = Array.isArray(relationProperty?.relation)
      ? relationProperty.relation.map(item => item?.id).filter(Boolean)
      : [];

    let displayTitle = entryTitle;

    if (relatedIds.length) {
      const bookId = relatedIds[0];
      if (!bookTitleCache.has(bookId)) {
        try {
          bookTitleCache.set(bookId, await getPageTitle(bookId, env));
        } catch {
          bookTitleCache.set(bookId, "");
        }
      }
      displayTitle = bookTitleCache.get(bookId) || entryTitle;
    }

    const blocks = await getBlockChildren(page.id, env);
    const photos = await collectJournalImages(
      blocks, page.id, displayTitle, page.url, env
      , origin
    );
    items.push(...photos);
  }

  return { items, truncated: query.truncated };
}

function imageContentType(bytes, header) {
  const b = new Uint8Array(bytes);

  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && String.fromCharCode(...b.slice(0, 3)) === "GIF") return "image/gif";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  if (b.length >= 12 && String.fromCharCode(...b.slice(4, 8)) === "ftyp") return "image/avif";

  const type = String(header || "").split(";")[0].trim().toLowerCase();
  return ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(type)
    ? type
    : "";
}

async function proxyImage(request, env, id, kind) {
  const isJournal = kind === "journal";
  const cache = caches.default;
  const cacheKey = new Request(
    new URL("/__anyee_final_image/" + kind + "/" + id, request.url)
  );

  const cached = await cache.match(cacheKey);
  if (cached) return withCors(cached);

  let sourceUrl = "";

  if (isJournal) {
    const block = await notionRequest(
      "https://api.notion.com/v1/blocks/" + encodeURIComponent(id),
      env
    );
    if (block.type !== "image" || !block.image) {
      return json({ ok: false, error: "journal_image_not_found" }, 404);
    }
    sourceUrl = fileUrl(block.image);
  } else {
    const c = config(env);
    const page = await notionRequest(
      "https://api.notion.com/v1/pages/" + encodeURIComponent(id),
      env
    );
    const schema = (await getDataSource(c.quoteDataSourceId, env)).properties || {};
    const property = propertyFrom(
      page.properties || {}, schema, c.imageProperty
    );
    sourceUrl = propertyImage(property);
  }

  if (!sourceUrl || !allowedFileUrl(sourceUrl)) {
    return json({
      ok: false,
      error: "image_file_unavailable",
      message: "Notion 记录中没有可代理的图片文件，或图片地址不受支持。"
    }, 404);
  }

  const upstream = await fetch(sourceUrl, { redirect: "follow" });
  if (!upstream.ok) {
    return json({
      ok: false,
      error: "image_upstream_failed",
      upstreamStatus: upstream.status
    }, 502);
  }

  const bytes = await upstream.arrayBuffer();
  const type = imageContentType(bytes, upstream.headers.get("Content-Type"));
  if (!type) {
    return json({ ok: false, error: "unsupported_image_type" }, 415);
  }

  const response = new Response(bytes, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": type,
      "Cache-Control": "public, max-age=" + CONFIG.imageCacheSeconds,
      "X-Content-Type-Options": "nosniff"
    }
  });

  await cache.put(cacheKey, response.clone());
  return response;
}

function errorResponse(error, route) {
  return json({
    ok: false,
    error: route + "_failed",
    message: error?.message || "Worker request failed",
    upstreamStatus: error?.status || null,
    code: error?.code || "unknown",
    detail: error?.details?.message || ""
  }, 502);
}

async function cachedJson(request, cacheName, makeData) {
  const cache = caches.default;
  const key = new Request(
    new URL("/__anyee_final_json/" + cacheName, request.url)
  );
  const cached = await cache.match(key);
  if (cached) return withCors(cached);

  const fresh = await makeData();
  if (fresh.ok) {
    const copy = fresh.clone();
    copy.headers.set(
      "Cache-Control",
      "public, max-age=" + CONFIG.jsonCacheSeconds
    );
    await cache.put(key, copy);
  }
  return withCors(fresh);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ ok: false, error: "method_not_allowed" }, 405);
    }

    if (url.pathname === "/healthz") {
      const c = config(env);
      return json({
        ok: true,
        worker: "anyee-notion-widget",
        notionTokenConfigured: Boolean(env.NOTION_TOKEN),
        quoteDataSourceConfigured: Boolean(c.quoteDataSourceId),
        journalDataSourceConfigured: Boolean(c.journalDataSourceId),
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
      return json({
        ok: false,
        error: "not_configured",
        message: "请在 Cloudflare Worker Secrets 中配置 NOTION_TOKEN。"
      }, 503);
    }

    if (url.pathname === "/public/api/quotes") {
      try {
        return await cachedJson(request, "quotes", async () => {
          const data = await getQuotes(env, url.origin);
          return json({
            ok: true,
            source: "notion",
            dataSourceName: "台词𝑳𝒊𝒏𝒆𝒔",
            count: data.items.length,
            truncated: data.truncated,
            retrievedAt: new Date().toISOString(),
            items: data.items
          });
        });
      } catch (error) {
        return errorResponse(error, "quotes");
      }
    }

    if (url.pathname === "/public/api/journal-photos") {
      try {
        return await cachedJson(request, "journal-photos", async () => {
          const data = await getJournalPhotos(env, url.origin);
          return json({
            ok: true,
            source: "notion",
            dataSourceName: "札记·𝑸𝒖𝒐𝒕𝒆",
            count: data.items.length,
            truncated: data.truncated,
            retrievedAt: new Date().toISOString(),
            items: data.items
          });
        });
      } catch (error) {
        return errorResponse(error, "journal_photos");
      }
    }

    const journalImage = url.pathname.match(
      /^\/public\/journal-image\/([0-9a-f-]{32,36})$/i
    );
    if (journalImage) {
      try {
        return await proxyImage(request, env, journalImage[1], "journal");
      } catch (error) {
        return errorResponse(error, "journal_image");
      }
    }

    const quoteImage = url.pathname.match(
      /^\/public\/image\/([0-9a-f-]{32,36})$/i
    );
    if (quoteImage) {
      try {
        return await proxyImage(request, env, quoteImage[1], "quote");
      } catch (error) {
        return errorResponse(error, "quote_image");
      }
    }

    return json({ ok: false, error: "not_found", path: url.pathname }, 404);
  }
};