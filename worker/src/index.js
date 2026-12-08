const DEFAULT_PROPERTIES = {
  quote: "句子",
  work: "剧名",
  role: "角色",
  image: "配图"
};

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }, headers || {})
  });
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function textFrom(parts) {
  if (!Array.isArray(parts)) return "";
  return parts.map(function (part) {
    return part.plain_text || (part.text && part.text.content) || "";
  }).join("");
}

function readTextProperty(property) {
  if (!property) return "";
  if (property.type === "title") return textFrom(property.title);
  if (property.type === "rich_text") return textFrom(property.rich_text);
  if (property.type === "text") return textFrom(property.text);
  return "";
}

function imageFrom(property) {
  if (!property || property.type !== "files" || !Array.isArray(property.files)) return "";
  const file = property.files.find(function (item) {
    return item.type === "external" || item.type === "file";
  });
  if (!file) return "";
  if (file.type === "external") return file.external && file.external.url || "";
  return file.file && file.file.url || "";
}

function mapPage(page, names) {
  const props = page.properties || {};
  const quote = readTextProperty(props[names.quote]);
  if (!quote.trim()) return null;
  const roleProp = props[names.role];
  const role = roleProp && roleProp.type === "select" && roleProp.select
    ? roleProp.select.name || ""
    : "";
  return {
    id: page.id,
    quote: quote,
    work: readTextProperty(props[names.work]),
    role: role,
    image: imageFrom(props[names.image]),
    notionUrl: page.url || "",
    createdTime: page.created_time || ""
  };
}

async function queryNotion(env) {
  const names = {
    quote: env.QUOTE_PROPERTY || DEFAULT_PROPERTIES.quote,
    work: env.WORK_PROPERTY || DEFAULT_PROPERTIES.work,
    role: env.ROLE_PROPERTY || DEFAULT_PROPERTIES.role,
    image: env.IMAGE_PROPERTY || DEFAULT_PROPERTIES.image
  };
  const items = [];
  let cursor = null;
  let pagesRead = 0;
  let hasMore = true;

  while (hasMore && pagesRead < 5) {
    const body = {
      page_size: 100,
      filter_properties: [names.quote, names.work, names.role, names.image]
    };
    if (cursor) body.start_cursor = cursor;

    const response = await fetch(
      "https://api.notion.com/v1/data_sources/" +
        encodeURIComponent(env.NOTION_DATA_SOURCE_ID) +
        "/query",
      {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + env.NOTION_TOKEN,
          "Notion-Version": env.NOTION_VERSION || "2025-09-03",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      }
    );

    if (!response.ok) {
      const errorBody = await response.json().catch(function () { return {}; });
      const error = new Error("Notion API request failed");
      error.status = response.status;
      error.code = errorBody.code || "notion_api_error";
      throw error;
    }

    const payload = await response.json();
    (payload.results || []).forEach(function (page) {
      const item = mapPage(page, names);
      if (item) items.push(item);
    });

    pagesRead += 1;
    hasMore = Boolean(payload.has_more && payload.next_cursor);
    cursor = payload.next_cursor || null;
  }

  return {
    items: items,
    truncated: hasMore,
    count: items.length,
    dataSourceName: "台词𝑳𝒊𝒏𝒆𝒔"
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request.headers.get("Origin") || "");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === "/healthz" && request.method === "GET") {
      return json({
        ok: true,
        notionTokenConfigured: Boolean(env.NOTION_TOKEN),
        dataSourceConfigured: Boolean(env.NOTION_DATA_SOURCE_ID),
        widgetAccessKeyConfigured: Boolean(env.WIDGET_ACCESS_KEY)
      }, 200, cors);
    }

    if (url.pathname !== "/api/quotes" || request.method !== "GET") {
      return json({ error: "not_found" }, 404, cors);
    }

    if (!env.NOTION_TOKEN || !env.NOTION_DATA_SOURCE_ID) {
      return json({
        error: "not_configured",
        message: "请先在 Cloudflare Worker 中配置 Notion secret 和 data source ID。"
      }, 503, cors);
    }

    if (!env.WIDGET_ACCESS_KEY) {
      return json({
        error: "widget_access_key_not_configured",
        message: "请先配置 WIDGET_ACCESS_KEY Secret，再开放小部件读取接口。"
      }, 503, cors);
    }
    const suppliedKey = url.searchParams.get("key") || "";
    if (suppliedKey !== env.WIDGET_ACCESS_KEY) {
      return json({ error: "unauthorized" }, 401, cors);
    }

    const cacheKey = new Request(url.origin + "/__anyee_quote_cache", { method: "GET" });
    if (typeof caches !== "undefined" && caches.default) {
      const cached = await caches.default.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        Object.entries(cors).forEach(function (entry) { headers.set(entry[0], entry[1]); });
        return new Response(cached.body, { status: cached.status, headers: headers });
      }
    }

    try {
      const data = await queryNotion(env);
      const response = json({
        ok: true,
        source: "notion",
        dataSourceName: data.dataSourceName,
        count: data.count,
        truncated: data.truncated,
        retrievedAt: new Date().toISOString(),
        items: data.items
      }, 200, Object.assign({}, cors, { "Cache-Control": "public, max-age=60" }));

      if (typeof caches !== "undefined" && caches.default) {
        await caches.default.put(cacheKey, response.clone());
      }
      return response;
    } catch (error) {
      const status = error.status === 401 || error.status === 403 ? 502 : 502;
      return json({
        error: "notion_unavailable",
        message: "暂时无法读取 Notion。请检查 Integration 是否已获授权，以及 Worker 的 secret 和数据库配置。",
        upstreamStatus: error.status || null,
        code: error.code || "unknown"
      }, status, cors);
    }
  }
};