const DEFAULT_PROPERTIES = {
  quote: "句子",
  work: "剧名",
  role: "角色",
  image: "配图"
};

const NOTION_VERSION_DEFAULT = "2026-12-01";
const IMAGE_CACHE_SECONDS = 300;
const JSON_CACHE_SECONDS = 30;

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

function readSelectProperty(property) {
  if (!property) return "";
  if (property.type === "select" || property.select) {
    return property.select?.name || "";
  }
  if (property.type === "multi_select" || property.multi_select) {
    return (property.multi_select || []).map((item) => item.name).filter(Boolean).join("、");
  }
  return "";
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
  const names = propertyNames(env);
  const fromProperty = imageFromProperty(page.properties?.[names.image]);
  if (fromProperty) return fromProperty;

  // Some entries store the picture as an image block in the page body,
  // rather than in the "配图" file property. Check those blocks as a fallback.
  let cursor = null;
  let rounds = 0;
  while (rounds < 3) {
    const endpoint = new URL(
      "https://api.notion.com/v1/blocks/" + encodeURIComponent(page.id) + "/children"
    );
    endpoint.searchParams.set("page_size", "100");
    if (cursor) endpoint.searchParams.set("start_cursor", cursor);

    const payload = await notionFetch(endpoint.toString(), env);
    for (const block of payload.results || []) {
      if (block.type === "image") {
        const imageUrl = extractFileUrl(block.image);
        if (imageUrl) return imageUrl;
      }
    }
    rounds += 1;
    if (!payload.has_more || !payload.next_cursor) break;
    cursor = payload.next_cursor;
  }
  return "";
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
  const items = [];
  let cursor = null;
  let pagesRead = 0;
  let hasMore = true;

  while (hasMore && pagesRead < 5) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;

    // Do not send filter_properties here. Notion expects property IDs,
    // not display names; omitting it returns all configured properties.
    const payload = await notionFetch(
      "https://api.notion.com/v1/data_sources/" +
        encodeURIComponent(env.NOTION_DATA_SOURCE_ID) + "/query",
      env,
      { method: "POST", body: JSON.stringify(body) }
    );

    for (const page of payload.results || []) {
      const props = page.properties || {};
      const quote = readTextProperty(props[names.quote]);
      if (!quote.trim()) continue;

      const originalImageUrl = imageFromProperty(props[names.image]);
      items.push({
        id: page.id,
        quote,
        work: readTextProperty(props[names.work]),
        role: readSelectProperty(props[names.role]),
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

async function handleImage(request, env, pageId) {
  if (!env.NOTION_TOKEN || !env.NOTION_DATA_SOURCE_ID) {
    return json({ error: "not_configured" }, 503);
  }
  if (!/^[0-9a-f-]{32,36}$/i.test(pageId)) {
    return json({ error: "invalid_page_id" }, 400);
  }

  const cache = caches.default;
  const cacheKey = new Request(new URL("/__image_cache/" + pageId, request.url));
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  try {
    const page = await notionFetch(notionPageUrl(pageId), env);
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

    const contentType = (upstream.headers.get("Content-Type") || "").split(";")[0].toLowerCase();
    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];
    if (!allowedTypes.includes(contentType)) {
      return json({ error: "unsupported_image_type", contentType }, 415);
    }

    const headers = new Headers({
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=" + IMAGE_CACHE_SECONDS,
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff"
    });
    const response = new Response(upstream.body, { status: 200, headers });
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
        imageProxyEnabled: true,
        endpoint: "/public/api/quotes"
      });
    }

    if (url.pathname === "/public/api/quotes") {
      if (!env.NOTION_TOKEN || !env.NOTION_DATA_SOURCE_ID) {
        return json({
          error: "not_configured",
          message: "请在 Cloudflare Worker 中配置 NOTION_TOKEN 和 NOTION_DATA_SOURCE_ID。"
        }, 503);
      }
      const cacheKey = new Request(new URL("/__quotes_cache", url.origin));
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
