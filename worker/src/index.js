// Cloudflare Git-connected build trigger: journal photo API deployment check.
const DEFAULT_PROPERTIES = {
  quote: "句子",
  work: "剧名",
  role: "角色",
  image: "配图"
};

const NOTION_VERSION_DEFAULT = "2026-12-01";
const IMAGE_CACHE_SECONDS = 300;
const JSON_CACHE_SECONDS = 30;
// Deployment trigger: journal photo API and image proxy are included in this Worker build.

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      ...extraHeaders
    }
  });
}

function notionHeaders(env) {
  return {
    Authorization: "Bearer " + env.NOTION_TOKEN,
    "Notion-Version": env.NOTION_VERSION || NOTION_VERSION_DEFAULT,
    "Content-Type": "application/json"
  };
}

function plainText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((part) => {
    if (typeof part === "string") return part;
    return part?.plain_text || part?.text?.content || "";
  }).join("");
}

function readTextProperty(property) {
  if (!property) return "";
  if (typeof property === "string") return property;
  // Notion title and rich_text are the official API types.
  if (Array.isArray(property.title)) return plainText(property.title);
  if (Array.isArray(property.rich_text)) return plainText(property.rich_text);
  // Defensive compatibility with text-shaped responses from wrappers.
  if (Array.isArray(property.text) || typeof property.text === "string") {
    return plainText(property.text);
  }
  if (typeof property.title === "string") return property.title;
  if (typeof property.rich_text === "string") return property.rich_text;
  return "";
}

function readPropertyValue(property) {
  if (!property) return "";
  if (Array.isArray(property.title)) return plainText(property.title);
  if (Array.isArray(property.rich_text)) return plainText(property.rich_text);
  if (property.select?.name) return property.select.name;
  if (Array.isArray(property.multi_select)) {
    return property.multi_select.map((item) => item?.name || "").filter(Boolean).join("、");
  }
  if (property.status?.name) return property.status.name;
  if (property.checkbox === true) return "是";
  if (property.checkbox === false) return "否";
  if (typeof property.number === "number") return String(property.number);
  if (typeof property.url === "string") return property.url;
  if (typeof property.email === "string") return property.email;
  if (typeof property.phone_number === "string") return property.phone_number;
  if (property.formula) {
    const formula = property.formula;
    if (typeof formula.string === "string") return formula.string;
    if (typeof formula.number === "number") return String(formula.number);
    if (typeof formula.boolean === "boolean") return formula.boolean ? "是" : "否";
    if (formula.date?.start) return formula.date.start;
  }
  if (property.type === "files" && Array.isArray(property.files)) {
    return property.files.map((file) => file?.name || "").filter(Boolean).join("、");
  }
  return readTextProperty(property);
}

function extractFileUrl(value) {
  if (!value) return "";
  if (typeof value === "string") {
    return /^https:\/\//i.test(value) ? value : "";
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractFileUrl(item);
      if (found) return found;
    }
    return "";
  }
  if (value.type === "external" && value.external?.url) return value.external.url;
  if (value.type === "file" && value.file?.url) return value.file.url;
  if (value.external?.url) return value.external.url;
  if (value.file?.url) return value.file.url;
  if (value.url && /^https:\/\//i.test(value.url)) return value.url;
  return "";
}

function imageFromProperty(property) {
  if (!property) return "";
  // Official Notion API file property shape: { type: "files", files: [...] }.
  if (property.type === "files" && Array.isArray(property.files)) {
    return extractFileUrl(property.files);
  }
  // Compatibility with alternate/simplified property shapes.
  if (property.type === "file") {
    return extractFileUrl(property.file || property.files || property);
  }
  return extractFileUrl(property.files || property.file || property);
}

function propertyNames(env) {
  return {
    quote: env.QUOTE_PROPERTY || DEFAULT_PROPERTIES.quote,
    work: env.WORK_PROPERTY || DEFAULT_PROPERTIES.work,
    role: env.ROLE_PROPERTY || DEFAULT_PROPERTIES.role,
    image: env.IMAGE_PROPERTY || DEFAULT_PROPERTIES.image
  };
}

function notionPageUrl(id) {
  return "https://api.notion.com/v1/pages/" + encodeURIComponent(id);
}

async function notionFetch(url, env, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: { ...notionHeaders(env), ...(init.headers || {}) }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.message || "Notion API request failed");
    error.status = response.status;
    error.code = body.code || "notion_api_error";
    throw error;
  }
  return response.json();
}

async function getPageImageUrl(page, env) {
  // Only use the image explicitly assigned to this record's own "配图" property.
  // Never infer a poster from images embedded in the page body.
  const names = propertyNames(env);
  let imageProperty = page.properties?.[names.image];

  // Some Notion API responses key page properties by their schema IDs.
  if (!imageProperty) {
    const dataSource = await notionFetch(
      "https://api.notion.com/v1/data_sources/" +
        encodeURIComponent(env.NOTION_DATA_SOURCE_ID),
      env
    );
    const imagePropertyId = dataSource.properties?.[names.image]?.id;
    if (imagePropertyId) imageProperty = page.properties?.[imagePropertyId];
  }

  return imageFromProperty(imageProperty);
}

function isAllowedNotionImageUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:" &&
      (host === "prod-files-secure.s3.us-west-2.amazonaws.com" ||
       host.endsWith(".amazonaws.com") ||
       host === "www.notion.so" ||
       host.endsWith(".notion.so"));
  } catch {
    return false;
  }
}

async function queryNotion(env, origin) {
  const names = propertyNames(env);

  // Resolve Notion property IDs first. Depending on the API response shape,
  // page properties may be keyed by property ID rather than display name.
  const dataSource = await notionFetch(
    "https://api.notion.com/v1/data_sources/" +
      encodeURIComponent(env.NOTION_DATA_SOURCE_ID),
    env
  );
  const propertyIds = {};
  for (const [propertyName, definition] of Object.entries(dataSource.properties || {})) {
    propertyIds[propertyName] = definition.id;
  }
  const getProperty = (properties, propertyName) =>
    properties[propertyName] ||
    (propertyIds[propertyName] ? properties[propertyIds[propertyName]] : undefined);

  const items = [];
  let cursor = null;
  let pagesRead = 0;
  let hasMore = true;

  while (hasMore && pagesRead < 5) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;

    // Notion-Version 2026-12-01 returns only the title property from
    // data-source query results unless filter_properties is explicitly set.
    // Request every property used by this widget (names are accepted here).
    const queryUrl = new URL(
      "https://api.notion.com/v1/data_sources/" +
        encodeURIComponent(env.NOTION_DATA_SOURCE_ID) + "/query"
    );
    for (const propertyName of Object.values(names)) {
      queryUrl.searchParams.append("filter_properties", propertyName);
    }
    const payload = await notionFetch(
      queryUrl.toString(),
      env,
      { method: "POST", body: JSON.stringify(body) }
    );

    for (const page of payload.results || []) {
      const props = page.properties || {};
      const quote = readTextProperty(getProperty(props, names.quote));
      if (!quote.trim()) continue;

      const originalImageUrl = imageFromProperty(getProperty(props, names.image));
      items.push({
        id: page.id,
        quote,
        work: readTextProperty(getProperty(props, names.work)),
        role: readPropertyValue(getProperty(props, names.role)),
        // Never expose expiring Notion S3 URLs in the public JSON.
        image: originalImageUrl
          ? origin + "/public/image/" + encodeURIComponent(page.id)
          : "",
        notionUrl: page.url || "",
        createdTime: page.created_time || ""
      });
    }

    pagesRead += 1;
    hasMore = Boolean(payload.has_more && payload.next_cursor);
    cursor = payload.next_cursor || null;
  }

  return { items, count: items.length, truncated: hasMore };
}


function readRelationIds(property) {
  if (!property) return [];
  if (Array.isArray(property.relation)) return property.relation.map((item) => item?.id).filter(Boolean);
  return [];
}

async function getNotionPageTitle(pageId, env) {
  const page = await notionFetch(notionPageUrl(pageId), env);
  for (const property of Object.values(page.properties || {})) {
    if (property?.type === "title" || Array.isArray(property?.title)) {
      const title = readTextProperty(property);
      if (title) return title;
    }
  }
  return "";
}

async function queryJournalPhotos(env, origin) {
  if (!env.JOURNAL_DATA_SOURCE_ID) throw new Error("JOURNAL_DATA_SOURCE_ID is not configured");
  const titleName = env.JOURNAL_TITLE_PROPERTY || "名称";
  const relationName = env.JOURNAL_BOOK_RELATION_PROPERTY || "🏰 阅读计划";
  const dataSource = await notionFetch(
    "https://api.notion.com/v1/data_sources/" + encodeURIComponent(env.JOURNAL_DATA_SOURCE_ID), env
  );
  const propertyIds = {};
  for (const [name, definition] of Object.entries(dataSource.properties || {})) propertyIds[name] = definition.id;
  const getProperty = (properties, name) => properties?.[name] || (propertyIds[name] ? properties?.[propertyIds[name]] : undefined);
  const items = [];
  const titleCache = new Map();
  let cursor = null, pagesRead = 0, hasMore = true;

  while (hasMore && pagesRead < 20) {
    const queryUrl = new URL("https://api.notion.com/v1/data_sources/" + encodeURIComponent(env.JOURNAL_DATA_SOURCE_ID) + "/query");
    queryUrl.searchParams.append("filter_properties", titleName);
    queryUrl.searchParams.append("filter_properties", relationName);
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const payload = await notionFetch(queryUrl.toString(), env, { method: "POST", body: JSON.stringify(body) });

    for (const page of payload.results || []) {
      const props = page.properties || {};
      const entryTitle = readTextProperty(getProperty(props, titleName));
      const bookIds = readRelationIds(getProperty(props, relationName));
      let bookTitle = entryTitle;
      if (bookIds.length) {
        const bookId = bookIds[0];
        if (!titleCache.has(bookId)) {
          try { titleCache.set(bookId, await getNotionPageTitle(bookId, env)); }
          catch { titleCache.set(bookId, ""); }
        }
        bookTitle = titleCache.get(bookId) || entryTitle;
      }

      let blockCursor = null, blockPagesRead = 0, blockHasMore = true;
      while (blockHasMore && blockPagesRead < 10) {
        const childrenUrl = new URL("https://api.notion.com/v1/blocks/" + encodeURIComponent(page.id) + "/children");
        childrenUrl.searchParams.set("page_size", "100");
        if (blockCursor) childrenUrl.searchParams.set("start_cursor", blockCursor);
        const children = await notionFetch(childrenUrl.toString(), env);
        for (const block of children.results || []) {
          if (block.type !== "image" || !block.image) continue;
          const imageUrl = extractFileUrl(block.image);
          if (!imageUrl || !isAllowedNotionImageUrl(imageUrl)) continue;
          const caption = plainText(block.image.caption || []);
          items.push({
            id: block.id, pageId: page.id, title: bookTitle || entryTitle || "札记照片",
            alt: caption, image: origin + "/public/journal-image/" + encodeURIComponent(block.id),
            notionUrl: page.url || ""
          });
        }
        blockPagesRead++;
        blockHasMore = Boolean(children.has_more && children.next_cursor);
        blockCursor = children.next_cursor || null;
      }
    }
    pagesRead++;
    hasMore = Boolean(payload.has_more && payload.next_cursor);
    cursor = payload.next_cursor || null;
  }
  return { items, count: items.length, truncated: hasMore };
}

async function handleJournalImage(request, env, blockId) {
  if (!env.NOTION_TOKEN || !env.JOURNAL_DATA_SOURCE_ID) return json({ error: "not_configured" }, 503);
  if (!/^[0-9a-f-]{32,36}$/i.test(blockId)) return json({ error: "invalid_block_id" }, 400);
  const cache = caches.default;
  const cacheKey = new Request(new URL("/__journal_image_cache_v1/" + blockId, request.url));
  const cached = await cache.match(cacheKey);
  if (cached) return cached;
  try {
    const block = await notionFetch("https://api.notion.com/v1/blocks/" + encodeURIComponent(blockId), env);
    if (block.type !== "image" || !block.image) return json({ error: "image_not_found" }, 404);
    const imageUrl = extractFileUrl(block.image);
    if (!imageUrl || !isAllowedNotionImageUrl(imageUrl)) return json({ error: "image_not_found" }, 404);
    const upstream = await fetch(imageUrl, { headers: { "User-Agent": "Anyee-Notion-Widget/1.0" } });
    if (!upstream.ok) return json({ error: "image_upstream_failed", upstreamStatus: upstream.status }, 502);
    const imageBytes = await upstream.arrayBuffer();
    const bytes = new Uint8Array(imageBytes);
    const upstreamType = (upstream.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    let detectedType = "";
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) detectedType = "image/png";
    else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) detectedType = "image/jpeg";
    else if (bytes.length >= 6 && String.fromCharCode(...bytes.slice(0, 3)) === "GIF") detectedType = "image/gif";
    else if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") detectedType = "image/webp";
    else if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp" && String.fromCharCode(...bytes.slice(8, 12)).startsWith("avif")) detectedType = "image/avif";
    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];
    const contentType = detectedType || (allowedTypes.includes(upstreamType) ? upstreamType : "");
    if (!contentType) return json({ error: "unsupported_image_type" }, 415);
    const response = new Response(imageBytes, { status: 200, headers: {
      "Content-Type": contentType, "Content-Length": String(bytes.byteLength),
      "Cache-Control": "public, max-age=" + IMAGE_CACHE_SECONDS,
      "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff"
    }});
    await cache.put(cacheKey, response.clone());
    return response;
  } catch (error) {
    return json({ error: "journal_image_proxy_failed", message: error.message || "札记图片代理读取失败。",
      upstreamStatus: error.status || null, code: error.code || "unknown" }, 502);
  }
}

async function handleImage(request, env, pageId) {
  if (!env.NOTION_TOKEN || !env.NOTION_DATA_SOURCE_ID) {
    return json({ error: "not_configured" }, 503);
  }
  if (!/^[0-9a-f-]{32,36}$/i.test(pageId)) {
    return json({ error: "invalid_page_id" }, 400);
  }

  const cache = caches.default;
  const cacheKey = new Request(new URL("/__image_cache_v4/" + pageId, request.url));
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  try {
    const page = await notionFetch(notionPageUrl(pageId), env);
    const parent = page.parent || {};
    const expectedDataSource = env.NOTION_DATA_SOURCE_ID;
    if (parent.data_source_id && parent.data_source_id !== expectedDataSource) {
      return json({ error: "image_not_found" }, 404);
    }
    if (parent.database_id && parent.database_id !== expectedDataSource && !parent.data_source_id) {
      // Legacy database parent responses are allowed; the image still comes
      // exclusively from this exact page's own 配图 property.
    }
    const imageUrl = await getPageImageUrl(page, env);
    if (!imageUrl || !isAllowedNotionImageUrl(imageUrl)) {
      return json({ error: "image_not_found", message: "Notion 页面中没有可用的配图文件。" }, 404);
    }

    const upstream = await fetch(imageUrl, {
      headers: { "User-Agent": "Anyee-Notion-Widget/1.0" }
    });
    if (!upstream.ok) {
      return json({
        error: "image_upstream_failed",
        upstreamStatus: upstream.status
      }, 502);
    }

    const upstreamType = (upstream.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    const imageBytes = await upstream.arrayBuffer();
    const bytes = new Uint8Array(imageBytes);

    // Notion or its storage layer may return the incomplete MIME value "image".
    // Detect the real format from the binary signature before serving the file.
    let detectedType = "";
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      detectedType = "image/png";
    } else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      detectedType = "image/jpeg";
    } else if (bytes.length >= 6 && String.fromCharCode(...bytes.slice(0, 3)) === "GIF") {
      detectedType = "image/gif";
    } else if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") {
      detectedType = "image/webp";
    } else if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp" && String.fromCharCode(...bytes.slice(8, 12)).startsWith("avif")) {
      detectedType = "image/avif";
    }

    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];
    const contentType = detectedType || (allowedTypes.includes(upstreamType) ? upstreamType : "");
    if (!contentType) {
      return json({ error: "unsupported_image_type", contentType: upstreamType || "missing", detected: false }, 415);
    }

    const headers = new Headers({
      "Content-Type": contentType,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "public, max-age=" + IMAGE_CACHE_SECONDS,
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff"
    });
    const response = new Response(imageBytes, { status: 200, headers });
    await cache.put(cacheKey, response.clone());
    return response;
  } catch (error) {
    return json({
      error: "image_proxy_failed",
      message: error.message || "图片代理读取失败。",
      upstreamStatus: error.status || null,
      code: error.code || "unknown"
    }, 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

    if (url.pathname === "/healthz") {
      return json({
        ok: true,
        notionTokenConfigured: Boolean(env.NOTION_TOKEN),
        dataSourceConfigured: Boolean(env.NOTION_DATA_SOURCE_ID),
        journalDataSourceConfigured: Boolean(env.JOURNAL_DATA_SOURCE_ID),
        imageProxyEnabled: true,
        journalPhotoEndpoint: "/public/api/journal-photos",
        endpoint: "/public/api/quotes"
      });
    }


    if (url.pathname === "/public/api/journal-photos") {
      if (!env.NOTION_TOKEN || !env.JOURNAL_DATA_SOURCE_ID) return json({
        error: "not_configured", message: "请在 Cloudflare Worker 中配置 NOTION_TOKEN 和 JOURNAL_DATA_SOURCE_ID。"
      }, 503);
      const cacheKey = new Request(new URL("/__journal_photos_cache_v1", url.origin));
      const cached = await caches.default.match(cacheKey);
      if (cached) return cached;
      try {
        const data = await queryJournalPhotos(env, url.origin);
        const response = json({ ok: true, source: "notion", dataSourceName: "札记·𝑸𝒖𝒐𝒕𝒆",
          count: data.count, truncated: data.truncated, retrievedAt: new Date().toISOString(), items: data.items
        }, 200, { "Cache-Control": "public, max-age=" + JSON_CACHE_SECONDS });
        await caches.default.put(cacheKey, response.clone());
        return response;
      } catch (error) {
        return json({ error: "journal_notion_unavailable",
          message: "暂时无法读取 Notion 札记照片，请检查 Worker 配置和 Integration 权限。",
          detail: error.message || "", upstreamStatus: error.status || null, code: error.code || "unknown"
        }, 502);
      }
    }
    const journalImageMatch = url.pathname.match(/^\/public\/journal-image\/([^/]+)$/);
    if (journalImageMatch) return handleJournalImage(request, env, decodeURIComponent(journalImageMatch[1]));

    if (url.pathname === "/public/api/quotes") {
      if (!env.NOTION_TOKEN || !env.NOTION_DATA_SOURCE_ID) {
        return json({
          error: "not_configured",
          message: "请在 Cloudflare Worker 中配置 NOTION_TOKEN 和 NOTION_DATA_SOURCE_ID。"
        }, 503);
      }
      const cacheKey = new Request(new URL("/__quotes_cache_v3", url.origin));
      const cached = await caches.default.match(cacheKey);
      if (cached) return cached;

      try {
        const data = await queryNotion(env, url.origin);
        const response = json({
          ok: true,
          source: "notion",
          dataSourceName: "台词𝑳𝒊𝒏𝒆𝒔",
          count: data.count,
          truncated: data.truncated,
          retrievedAt: new Date().toISOString(),
          items: data.items
        }, 200, { "Cache-Control": "public, max-age=" + JSON_CACHE_SECONDS });
        await caches.default.put(cacheKey, response.clone());
        return response;
      } catch (error) {
        return json({
          error: "notion_unavailable",
          message: "暂时无法读取 Notion，请检查 Integration 授权和 Worker 配置。",
          detail: error.message || "",
          upstreamStatus: error.status || null,
          code: error.code || "unknown"
        }, 502);
      }
    }

    const imageMatch = url.pathname.match(/^\/public\/image\/([^/]+)$/);
    if (imageMatch) {
      return handleImage(request, env, decodeURIComponent(imageMatch[1]));
    }

    return json({ error: "not_found" }, 404);
  }
};
