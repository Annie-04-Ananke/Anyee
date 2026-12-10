/**
 * ANYEE — Notion Quote + Journal Photo Worker
 * Cloudflare Worker entry: worker/src/index.js
 *
 * Required Cloudflare Secret: NOTION_TOKEN
 * Optional vars are defined in worker/wrangler.toml.
 *
 * Uses the stable Notion 2025-09-03 data-source API.
 * Supports both database_id and data_source_id in the configured IDs:
 * - First tries GET /v1/data_sources/{id}
 * - If that is not a data source, resolves GET /v1/databases/{id}
 *   and uses its data_sources[].id
 */

const CONFIG = {
  notionVersion: "2025-09-03",
  quoteDatabaseOrSourceId: "27f481e6-bf6e-8104-89c7-000b77108455",
  journalDatabaseOrSourceId: "431481e6-bf6e-8099-bbab-000b2b9c87c5",
  quoteProperty: "句子",
  workProperty: "剧名",
  roleProperty: "角色",
  imageProperty: "配图",
  journalTitleProperty: "名称",
  journalRelationProperty: "🏰 阅读计划",
  journalImageProperty: "图片",
  journalCaptionProperty: "图片说明",
  quoteSourceName: "台词𝑳𝒊𝒏𝒆𝒔",
  journalSourceName: "𝑸𝒖𝒐𝒕𝒆",
  jsonCacheSeconds: 10,
  imageCacheSeconds: 180,
  maxDatabasePages: 30,
  maxBlockPages: 10,
  maxBlockDepth: 6
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Private-Network": "true",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Accept, Content-Type, Origin, X-Requested-With, Cache-Control, Pragma",
  "Access-Control-Expose-Headers": "Content-Type, Cache-Control, X-Content-Type-Options",
  "Access-Control-Max-Age": "86400",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Vary": "Origin"
};

function json(data, status = 200, extra = {}) {
  const headers = new Headers(CORS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Response(JSON.stringify(data), { status, headers });
}

function withCors(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function cfg(env) {
  return {
    notionVersion: CONFIG.notionVersion,
    quoteId: env.NOTION_DATA_SOURCE_ID || CONFIG.quoteDatabaseOrSourceId,
    journalId: env.JOURNAL_DATA_SOURCE_ID || CONFIG.journalDatabaseOrSourceId,
    quoteProperty: env.QUOTE_PROPERTY || CONFIG.quoteProperty,
    workProperty: env.WORK_PROPERTY || CONFIG.workProperty,
    roleProperty: env.ROLE_PROPERTY || CONFIG.roleProperty,
    imageProperty: env.IMAGE_PROPERTY || CONFIG.imageProperty,
    journalTitleProperty: env.JOURNAL_TITLE_PROPERTY || CONFIG.journalTitleProperty,
    journalRelationProperty: env.JOURNAL_BOOK_RELATION_PROPERTY || CONFIG.journalRelationProperty,
    journalImageProperty: env.JOURNAL_IMAGE_PROPERTY || CONFIG.journalImageProperty,
    journalCaptionProperty: env.JOURNAL_CAPTION_PROPERTY || CONFIG.journalCaptionProperty
  };
}

function notionHeaders(env) {
  return {
    Authorization: "Bearer " + env.NOTION_TOKEN,
    "Notion-Version": cfg(env).notionVersion,
    "Content-Type": "application/json"
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function notionRequest(url, env, init = {}) {
  const maxAttempts = 3;
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        ...init,
        headers: { ...notionHeaders(env), ...(init.headers || {}) }
      });
    } catch (cause) {
      lastError = new Error("连接 Notion API 失败：" + (cause?.message || "网络请求失败"));
      lastError.code = "notion_network_error";
      if (attempt + 1 < maxAttempts) {
        await sleep(250 * (attempt + 1));
        continue;
      }
      throw lastError;
    }

    const body = await response.json().catch(() => ({}));
    if (response.ok) return body;

    const retryable = response.status === 429 || response.status >= 500;
    if (retryable && attempt + 1 < maxAttempts) {
      const retryAfter = Number(response.headers.get("Retry-After"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(3000, retryAfter * 1000)
        : 250 * (2 ** attempt);
      await sleep(delay);
      continue;
    }

    const error = new Error(body.message || body.error || "Notion API 请求失败");
    error.status = response.status;
    error.code = body.code || "notion_api_error";
    error.details = body;
    throw error;
  }

  throw lastError || new Error("Notion API 请求失败");
}

/* Resolve either a data source ID or a database ID. */
async function resolveDataSource(id, env, preferredName) {
  try {
    const source = await notionRequest(
      "https://api.notion.com/v1/data_sources/" + encodeURIComponent(id),
      env
    );
    return { id: source.id || id, properties: source.properties || {}, name: source.title?.[0]?.plain_text || "" };
  } catch (error) {
    if (error.status !== 404 && error.status !== 400) throw error;
  }

  const database = await notionRequest(
    "https://api.notion.com/v1/databases/" + encodeURIComponent(id),
    env
  );
  const sources = Array.isArray(database.data_sources) ? database.data_sources : [];
  if (!sources.length) {
    const error = new Error("数据库中没有可读取的数据源。请确认 Integration 已连接该数据库。");
    error.code = "database_has_no_data_sources";
    throw error;
  }

  let selected = null;
  if (preferredName) {
    selected = sources.find(item => String(item.name || "").includes(preferredName));
  }
  if (!selected && sources.length === 1) selected = sources[0];
  if (!selected && sources.length > 1) {
    const error = new Error("该数据库包含多个数据源，无法安全判断应读取哪一个。请提供正确的数据源 ID。");
    error.code = "multiple_data_sources";
    throw error;
  }

  const source = await notionRequest(
    "https://api.notion.com/v1/data_sources/" + encodeURIComponent(selected.id),
    env
  );
  return { id: source.id || selected.id, properties: source.properties || {}, name: selected.name || "" };
}

function richText(value) {
  if (!Array.isArray(value)) return "";
  return value.map(part => part?.plain_text || part?.text?.content || "").join("");
}

function propertyFrom(properties, schema, name) {
  if (!properties || !name) return undefined;
  if (properties[name]) return properties[name];
  const definition = schema?.[name];
  if (definition?.id && properties[definition.id]) return properties[definition.id];
  return undefined;
}

function textFromProperty(property) {
  if (!property) return "";
  if (Array.isArray(property.title)) return richText(property.title);
  if (Array.isArray(property.rich_text)) return richText(property.rich_text);
  if (property.select?.name) return property.select.name;
  if (property.status?.name) return property.status.name;
  if (Array.isArray(property.multi_select)) return property.multi_select.map(x => x?.name).filter(Boolean).join("、");
  if (typeof property.number === "number") return String(property.number);
  if (typeof property.checkbox === "boolean") return property.checkbox ? "是" : "否";
  if (typeof property.url === "string") return property.url;
  if (property.formula) {
    const f = property.formula;
    if (typeof f.string === "string") return f.string;
    if (typeof f.number === "number") return String(f.number);
    if (typeof f.boolean === "boolean") return f.boolean ? "是" : "否";
    if (f.date?.start) return f.date.start;
  }
  if (property.rollup) {
    const r = property.rollup;
    if (typeof r.number === "number") return String(r.number);
    if (Array.isArray(r.array)) return r.array.map(textFromProperty).filter(Boolean).join("、");
    if (r.date?.start) return r.date.start;
  }
  return "";
}

function getFileUrl(value) {
  if (!value) return "";
  if (typeof value === "string") return value.toLowerCase().startsWith("https://") ? value : "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = getFileUrl(item);
      if (found) return found;
    }
    return "";
  }
  if (value.type === "file" && value.file?.url) return value.file.url;
  if (value.type === "external" && value.external?.url) return value.external.url;
  if (value.file?.url) return value.file.url;
  if (value.external?.url) return value.external.url;
  if (typeof value.url === "string" && value.url.toLowerCase().startsWith("https://")) return value.url;
  return "";
}

function imageFromProperty(property) {
  if (!property) return "";

  // Notion REST represents a Files property as { type: "files", files: [...] }.
  // Some adapters expose a single File object instead; support both shapes.
  if (Array.isArray(property.files)) return getFileUrl(property.files);
  if (property.type === "files") return getFileUrl(property.files || []);
  if (property.type === "file" || property.file || property.external) {
    return getFileUrl(property.file || property.external || property);
  }
  return getFileUrl(property);
}

function allowedNotionFileUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;

    let host = url.hostname.toLowerCase();
    if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
    if (!host || host === "localhost" || host.endsWith(".localhost") ||
        host.endsWith(".local") || host.endsWith(".internal") ||
        host === "metadata.google.internal" || host === "metadata") return false;

    // Notion 上传文件通常使用 AWS S3 / Notion 文件域名；
    // Notion 的 external 图片块也可能使用其他公开 HTTPS 图片 CDN。
    // 拒绝本机、私网、链路本地和保留 IPv4 地址，避免把图片代理变成内网代理。
    const ipv4 = host.match(new RegExp("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$"));
    if (ipv4) {
      const octets = ipv4.slice(1).map(Number);
      if (octets.some(n => n < 0 || n > 255)) return false;
      const [x, y] = octets;
      if (x === 0 || x === 10 || x === 127 || x >= 224 ||
          (x === 100 && y >= 64 && y <= 127) ||
          (x === 169 && y === 254) ||
          (x === 172 && y >= 16 && y <= 31) ||
          (x === 192 && (y === 0 || y === 168)) ||
          (x === 198 && (y === 18 || y === 19 || y === 51)) ||
          (x === 203 && y === 0)) return false;
    }
    if (host.includes(":")) return false; // 不代理 IPv6 字面量地址

    return true;
  } catch {
    return false;
  }
}

function imageEndpoint(origin, route, id) {
  return origin + route + encodeURIComponent(id);
}

async function querySource(sourceId, env) {
  const results = [];
  let cursor = null;
  let hasMore = true;
  let pages = 0;

  while (hasMore && pages < CONFIG.maxDatabasePages) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const data = await notionRequest(
      "https://api.notion.com/v1/data_sources/" + encodeURIComponent(sourceId) + "/query",
      env,
      { method: "POST", body: JSON.stringify(body) }
    );
    results.push(...(data.results || []));
    hasMore = Boolean(data.has_more && data.next_cursor);
    cursor = data.next_cursor || null;
    pages++;
  }
  return { results, truncated: hasMore };
}

async function getPageTitle(pageId, env) {
  const page = await notionRequest(
    "https://api.notion.com/v1/pages/" + encodeURIComponent(pageId),
    env
  );
  for (const prop of Object.values(page.properties || {})) {
    if (prop?.type === "title" || Array.isArray(prop?.title)) {
      const title = richText(prop.title || []);
      if (title) return title;
    }
  }
  return "";
}

async function readProperty(property, env, titleCache) {
  if (!property) return "";
  const basic = textFromProperty(property);
  if (basic) return basic;

  if (Array.isArray(property.relation) && property.relation.length) {
    const names = [];
    for (const item of property.relation) {
      if (!item?.id) continue;
      if (!titleCache.has(item.id)) {
        try {
          titleCache.set(item.id, await getPageTitle(item.id, env));
        } catch {
          titleCache.set(item.id, "");
        }
      }
      const name = titleCache.get(item.id);
      if (name) names.push(name);
    }
    return names.join("、");
  }
  return "";
}

async function getQuotes(env, origin) {
  const c = cfg(env);
  const source = await resolveDataSource(c.quoteId, env, CONFIG.quoteSourceName);
  const query = await querySource(source.id, env);
  const items = [];
  const titleCache = new Map();

  for (const page of query.results) {
    const props = page.properties || {};
    const quote = await readProperty(propertyFrom(props, source.properties, c.quoteProperty), env, titleCache);
    if (!quote.trim()) continue;

    const work = await readProperty(propertyFrom(props, source.properties, c.workProperty), env, titleCache);
    const role = await readProperty(propertyFrom(props, source.properties, c.roleProperty), env, titleCache);
    const imageProperty = propertyFrom(props, source.properties, c.imageProperty);
    const sourceImage = imageFromProperty(imageProperty);

    items.push({
      id: page.id,
      quote,
      work,
      role,
      image: sourceImage && allowedNotionFileUrl(sourceImage)
        ? imageEndpoint(origin, "/public/image/", page.id)
        : "",
      imageSource: sourceImage && allowedNotionFileUrl(sourceImage) ? "quote-file" : "",
      notionUrl: page.url || "",
      createdTime: page.created_time || ""
    });
  }
  return { items, truncated: query.truncated, sourceId: source.id };
}

async function getBlockChildren(blockId, env) {
  const results = [];
  let cursor = null;
  let hasMore = true;
  let pages = 0;

  while (hasMore && pages < CONFIG.maxBlockPages) {
    const url = new URL("https://api.notion.com/v1/blocks/" + encodeURIComponent(blockId) + "/children");
    url.searchParams.set("page_size", "100");
    if (cursor) url.searchParams.set("start_cursor", cursor);
    const data = await notionRequest(url.toString(), env);
    results.push(...(data.results || []));
    hasMore = Boolean(data.has_more && data.next_cursor);
    cursor = data.next_cursor || null;
    pages++;
  }
  return results;
}

async function collectImages(blocks, pageId, title, pageUrl, env, origin, depth = 0, output = []) {
  for (const block of blocks) {
    if (block.type === "image" && block.image) {
      const sourceUrl = getFileUrl(block.image);
      if (sourceUrl && allowedNotionFileUrl(sourceUrl)) {
        output.push({
          id: block.id,
          pageId,
          title: title || "札记照片",
          alt: richText(block.image.caption || []),
          image: imageEndpoint(origin, "/public/journal-image/", block.id),
          imageSource: "journal-block",
          notionUrl: pageUrl || ""
        });
      }
    }

    if (block.has_children && depth < CONFIG.maxBlockDepth) {
      const children = await getBlockChildren(block.id, env);
      await collectImages(children, pageId, title, pageUrl, env, origin, depth + 1, output);
    }
  }
  return output;
}

async function getJournalPhotos(env, origin) {
  const c = cfg(env);
  const source = await resolveDataSource(c.journalId, env, CONFIG.journalSourceName);
  const query = await querySource(source.id, env);
  const items = [];
  const titleCache = new Map();

  for (const page of query.results) {
    const props = page.properties || {};
    const entryTitle = await readProperty(propertyFrom(props, source.properties, c.journalTitleProperty), env, titleCache);
    const relation = propertyFrom(props, source.properties, c.journalRelationProperty);
    let displayTitle = entryTitle;

    if (Array.isArray(relation?.relation) && relation.relation.length) {
      const bookId = relation.relation[0]?.id;
      if (bookId) {
        if (!titleCache.has(bookId)) {
          try {
            titleCache.set(bookId, await getPageTitle(bookId, env));
          } catch {
            titleCache.set(bookId, "");
          }
        }
        displayTitle = titleCache.get(bookId) || entryTitle;
      }
    }

    // 支持两种札记图片来源：
    // 1) Notion 数据库「图片」Files & media 属性；
    // 2) 页面正文中的 image block（含嵌套子页面/折叠块）。
    const imageProperty = propertyFrom(props, source.properties, c.journalImageProperty);
    const propertyImage = imageFromProperty(imageProperty);
    const captionProperty = propertyFrom(props, source.properties, c.journalCaptionProperty);
    const propertyCaption = await readProperty(captionProperty, env, titleCache);

    if (propertyImage && allowedNotionFileUrl(propertyImage)) {
      items.push({
        id: page.id,
        pageId: page.id,
        title: displayTitle || entryTitle || "札记照片",
        alt: propertyCaption || "",
        image: imageEndpoint(origin, "/public/journal-file/", page.id),
        imageSource: "journal-file",
        notionUrl: page.url || ""
      });
    }

    const blocks = await getBlockChildren(page.id, env);
    const photos = await collectImages(blocks, page.id, displayTitle, page.url, env, origin);
    items.push(...photos);
  }

  return { items, truncated: query.truncated, sourceId: source.id };
}


async function deepHealth(env, origin) {
  const checks = {};
  let quoteData = null;
  let journalData = null;

  try {
    quoteData = await getQuotes(env, origin);
    checks.quotes = {
      ok: true,
      count: quoteData.items.length,
      workCount: quoteData.items.filter(item => Boolean(item.work)).length,
      roleCount: quoteData.items.filter(item => Boolean(item.role)).length,
      imageCount: quoteData.items.filter(item => Boolean(item.image)).length,
      dataSourceId: quoteData.sourceId,
      truncated: quoteData.truncated
    };
  } catch (error) {
    checks.quotes = {
      ok: false,
      message: error?.message || "影视台词数据源读取失败",
      code: error?.code || "unknown",
      upstreamStatus: error?.status || null
    };
  }

  try {
    journalData = await getJournalPhotos(env, origin);
    checks.journalPhotos = {
      ok: true,
      count: journalData.items.length,
      imageCount: journalData.items.length,
      dataSourceId: journalData.sourceId,
      truncated: journalData.truncated
    };
  } catch (error) {
    checks.journalPhotos = {
      ok: false,
      message: error?.message || "札记照片数据源读取失败",
      code: error?.code || "unknown",
      upstreamStatus: error?.status || null
    };
  }

  checks.quoteFields = quoteData ? {
    ok: quoteData.items.some(item => Boolean(item.work)) && quoteData.items.some(item => Boolean(item.role)),
    workCount: quoteData.items.filter(item => Boolean(item.work)).length,
    roleCount: quoteData.items.filter(item => Boolean(item.role)).length,
    message: "检查至少有一条剧名和角色字段可供前端显示。"
  } : { ok: false, workCount: 0, roleCount: 0, message: "影视台词数据源不可用。" };

  checks.quoteImage = quoteData
    ? await inspectImageSample(quoteData.items, "quote-file", env)
    : { ok: false, checked: false, reason: "quote_feed_unavailable" };

  checks.journalImage = journalData
    ? await inspectImageSample(journalData.items, null, env)
    : { ok: false, checked: false, reason: "journal_feed_unavailable" };

  const ok = checks.quotes.ok && checks.journalPhotos.ok &&
    checks.quoteFields.ok && checks.quoteImage.ok && checks.journalImage.ok;

  return {
    ok,
    worker: "anyee-notion-widget",
    notionTokenConfigured: Boolean(env.NOTION_TOKEN),
    notionVersion: cfg(env).notionVersion,
    checks
  };
}

function detectImageType(buffer, header, sourceUrl = "") {
  const b = new Uint8Array(buffer);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && String.fromCharCode(...b.slice(0, 3)) === "GIF") return "image/gif";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  if (b.length >= 12 && String.fromCharCode(...b.slice(4, 8)) === "ftyp") return "image/avif";
  const type = String(header || "").split(";")[0].trim().toLowerCase();
  try {
    const path = new URL(sourceUrl).pathname.toLowerCase();
    if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
    if (path.endsWith(".png")) return "image/png";
    if (path.endsWith(".webp")) return "image/webp";
    if (path.endsWith(".gif")) return "image/gif";
    if (path.endsWith(".avif")) return "image/avif";
  } catch {}
  return ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(type) ? type : "";
}

async function fetchPublicImage(sourceUrl) {
  let target = new URL(sourceUrl);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!allowedNotionFileUrl(target.toString())) {
      throw new Error("图片地址不是受支持的公开 HTTPS 地址。");
    }
    const response = await fetch(target.toString(), { redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("Location");
      if (!location) return response;
      target = new URL(location, target);
      continue;
    }
    return response;
  }
  throw new Error("图片服务器重定向次数过多。");
}

async function getImageSourceUrl(id, env, kind) {
  let sourceUrl = "";

  if (kind === "journal-block") {
    const block = await notionRequest(
      "https://api.notion.com/v1/blocks/" + encodeURIComponent(id),
      env
    );
    if (block.type === "image" && block.image) sourceUrl = getFileUrl(block.image);
  } else if (kind === "journal-file") {
    const c = cfg(env);
    const page = await notionRequest(
      "https://api.notion.com/v1/pages/" + encodeURIComponent(id),
      env
    );
    const source = await resolveDataSource(c.journalId, env, CONFIG.journalSourceName);
    const prop = propertyFrom(page.properties || {}, source.properties, c.journalImageProperty);
    sourceUrl = imageFromProperty(prop);
  } else if (kind === "quote-file") {
    const c = cfg(env);
    const page = await notionRequest(
      "https://api.notion.com/v1/pages/" + encodeURIComponent(id),
      env
    );
    const source = await resolveDataSource(c.quoteId, env, CONFIG.quoteSourceName);
    const prop = propertyFrom(page.properties || {}, source.properties, c.imageProperty);
    sourceUrl = imageFromProperty(prop);
  } else {
    const error = new Error("不支持的图片来源类型。");
    error.code = "unsupported_image_source";
    error.status = 400;
    throw error;
  }

  if (!sourceUrl || !allowedNotionFileUrl(sourceUrl)) {
    const error = new Error("Notion 图片文件不存在，或图片地址不是安全的公开 HTTPS 地址。");
    error.code = "image_file_unavailable";
    error.status = 404;
    throw error;
  }
  return sourceUrl;
}

async function fetchImageBytes(sourceUrl) {
  const upstream = await fetchPublicImage(sourceUrl);
  if (!upstream.ok) {
    const error = new Error("图片源服务器返回 HTTP " + upstream.status);
    error.code = "image_upstream_failed";
    error.status = upstream.status;
    throw error;
  }

  const bytes = await upstream.arrayBuffer();
  const type = detectImageType(bytes, upstream.headers.get("Content-Type"), sourceUrl);
  if (!type) {
    const error = new Error("图片源返回的内容不是支持的图片格式。");
    error.code = "unsupported_image_type";
    error.status = 415;
    throw error;
  }
  return { bytes, type };
}

async function inspectImageSample(items, kind, env) {
  const candidate = (items || []).find(item => item?.id && item?.image && (kind ? item.imageSource === kind : true));
  if (!candidate) {
    return {
      ok: false,
      checked: false,
      reason: "no_image_records",
      message: "数据源可读取，但没有图片记录可供抽查；请检查 Notion 图片字段或正文图片块。"
    };
  }

  try {
    const sourceKind = kind || candidate.imageSource;
    if (!sourceKind) throw new Error("图片记录缺少来源标记。");
    const sourceUrl = await getImageSourceUrl(candidate.id, env, sourceKind);
    const result = await fetchImageBytes(sourceUrl);
    return {
      ok: true,
      checked: true,
      contentType: result.type,
      bytes: result.bytes.byteLength
    };
  } catch (error) {
    return {
      ok: false,
      checked: true,
      message: error?.message || "图片读取失败",
      code: error?.code || "image_probe_failed",
      upstreamStatus: error?.status || null
    };
  }
}

function workerCache() {
  try {
    return globalThis.caches && globalThis.caches.default
      ? globalThis.caches.default
      : null;
  } catch {
    return null;
  }
}

async function cacheMatch(key) {
  const cache = workerCache();
  if (!cache) return null;
  try {
    return await cache.match(key);
  } catch {
    // 缓存不可用时直接回源，不影响两个 API 的正常读取。
    return null;
  }
}

async function cachePut(key, response) {
  const cache = workerCache();
  if (!cache) return;
  try {
    await cache.put(key, response);
  } catch {
    // 缓存写入失败不应让图片或 JSON 接口失败。
  }
}

async function proxyImage(request, env, id, kind) {
  const key = new Request(new URL("/__anyee_image/" + kind + "/" + id, request.url));
  const cached = await cacheMatch(key);
  if (cached) return withCors(cached);

  const sourceUrl = await getImageSourceUrl(id, env, kind);
  const result = await fetchImageBytes(sourceUrl);

  const response = new Response(result.bytes, {
    status: 200,
    headers: {
      ...CORS,
      "Content-Type": result.type,
      "Cache-Control": "public, max-age=" + CONFIG.imageCacheSeconds,
      "X-Content-Type-Options": "nosniff"
    }
  });
  await cachePut(key, response.clone());
  return response;
}

async function cachedJson(request, keyName, create) {
  const key = new Request(new URL("/__anyee_json/" + keyName, request.url));
  const cached = await cacheMatch(key);
  if (cached) return withCors(cached);

  const response = await create();
  if (response.ok) {
    // Build a fresh Response rather than mutating cloned response headers;
    // this avoids immutable-header failures on some Workers runtimes.
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "public, max-age=" + CONFIG.jsonCacheSeconds);
    const copy = new Response(response.clone().body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
    await cachePut(key, copy);
  }
  return withCors(response);
}

function errorResponse(error, route) {
  return json({
    ok: false,
    error: route + "_failed",
    message: error?.message || "Worker 执行失败",
    upstreamStatus: error?.status || null,
    code: error?.code || "unknown",
    detail: error?.details?.message || ""
  }, 502);
}

async function handle(request, env) {
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    const headers = new Headers(CORS);
    const requestedHeaders = request.headers.get("Access-Control-Request-Headers");
    if (requestedHeaders) headers.set("Access-Control-Allow-Headers", requestedHeaders);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "GET" && request.method !== "HEAD") return json({ ok: false, error: "method_not_allowed" }, 405);

  if (url.pathname === "/healthz" || url.pathname === "/health") {
    const c = cfg(env);
    if (url.searchParams.get("deep") === "1") {
      if (!env.NOTION_TOKEN) {
        return json({
          ok: false,
          worker: "anyee-notion-widget",
          notionTokenConfigured: false,
          message: "请在 Cloudflare Worker Secrets 中配置 NOTION_TOKEN。"
        }, 503);
      }
      const result = await deepHealth(env, url.origin);
      return json(result, result.ok ? 200 : 503);
    }
    return json({
      ok: true,
      worker: "anyee-notion-widget",
      notionTokenConfigured: Boolean(env.NOTION_TOKEN),
      quoteDatabaseOrSourceConfigured: Boolean(c.quoteId),
      journalDatabaseOrSourceConfigured: Boolean(c.journalId),
      notionVersion: c.notionVersion,
      deepCheck: "/healthz?deep=1",
      endpoints: [
        "/public/api/quotes",
        "/public/api/journal-photos",
        "/public/image/{pageId}",
        "/public/journal-image/{blockId}",
        "/public/journal-file/{pageId}"
      ]
    });
  }

  if (!env.NOTION_TOKEN) {
    return json({ ok: false, error: "not_configured", message: "Cloudflare Worker 尚未配置 NOTION_TOKEN Secret。" }, 503);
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
          resolvedDataSourceId: data.sourceId,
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
          resolvedDataSourceId: data.sourceId,
          retrievedAt: new Date().toISOString(),
          items: data.items
        });
      });
    } catch (error) {
      return errorResponse(error, "journal_photos");
    }
  }

  const journalBlockImage = url.pathname.match(new RegExp("^/public/journal-image/([0-9a-f-]{32,36})$", "i"));
  if (journalBlockImage) {
    try {
      return await proxyImage(request, env, journalBlockImage[1], "journal-block");
    } catch (error) {
      return errorResponse(error, "journal_block_image");
    }
  }

  const journalFileImage = url.pathname.match(new RegExp("^/public/journal-file/([0-9a-f-]{32,36})$", "i"));
  if (journalFileImage) {
    try {
      return await proxyImage(request, env, journalFileImage[1], "journal-file");
    } catch (error) {
      return errorResponse(error, "journal_file_image");
    }
  }

  const quoteImage = url.pathname.match(new RegExp("^/public/image/([0-9a-f-]{32,36})$", "i"));
  if (quoteImage) {
    try {
      return await proxyImage(request, env, quoteImage[1], "quote-file");
    } catch (error) {
      return errorResponse(error, "quote_image");
    }
  }

  return json({ ok: false, error: "not_found", path: url.pathname }, 404);
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      return errorResponse(error, "worker");
    }
  }
};
