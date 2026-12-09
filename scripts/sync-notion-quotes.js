const fs = require("node:fs/promises");
const path = require("node:path");

const TOKEN = process.env.NOTION_TOKEN;
const DATA_SOURCE_ID = "27f481e6-bf6e-8104-89c7-000b77108455";
const NOTION_VERSION = "2026-12-01";
const PROPERTIES = { quote: "句子", work: "剧名", role: "角色", image: "配图" };

if (!TOKEN) throw new Error("Missing NOTION_TOKEN environment secret.");

function readText(property) {
  if (property == null) return "";
  if (typeof property === "string") return property;
  if (Array.isArray(property)) {
    return property.map(part => typeof part === "string" ? part : (part.plain_text || part.text?.content || "")).join("");
  }
  // Notion API text properties are normally rich_text; the connected data source
  // may also expose simple text values depending on its property representation.
  const parts = property.type === "title" ? property.title :
    property.type === "rich_text" ? property.rich_text :
    property.type === "text" ? property.text : null;
  if (typeof parts === "string") return parts;
  if (Array.isArray(parts)) {
    return parts.map(part => typeof part === "string" ? part : (part.plain_text || part.text?.content || "")).join("");
  }
  if (typeof property.name === "string") return property.name;
  return "";
}

function readRole(property) {
  if (property == null) return "";
  if (typeof property === "string") return property;
  if (property.type === "select") return property.select?.name || "";
  if (property.select?.name) return property.select.name;
  return readText(property);
}

function readImage(property) {
  if (property == null) return "";
  let files = property.files || property.file || property.images || [];
  if (typeof files === "string") {
    try { files = JSON.parse(files); } catch { files = []; }
  }
  if (!Array.isArray(files)) files = [files];
  const file = files.find(item => item && (item.type === "external" || item.type === "file" || item.external?.url || item.file?.url || item.url));
  if (!file) return "";
  if (file.type === "external") return file.external?.url || "";
  if (file.type === "file") return file.file?.url || "";
  return file.external?.url || file.file?.url || file.url || "";
}

async function findCachedImage(pageId) {
  const directory = path.join(process.cwd(), "assets", "quotes");
  let names = [];
  try { names = await fs.readdir(directory); } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
  const match = names.find(name => name.startsWith(`${pageId}.`) && /\.(jpg|png|webp|gif|avif)$/i.test(name));
  return match ? `./assets/quotes/${match}` : "";
}

async function retrievePage(pageId) {
  const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Notion-Version": NOTION_VERSION
    }
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(`Notion page retrieve ${response.status}: ${payload.message || payload.code || "request failed"}`);
  }
  return payload;
}

async function main() {
  const items = [];
  let cursor;
  let propertyDiagnostics = null;
  do {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const response = await fetch(`https://api.notion.com/v1/data_sources/${DATA_SOURCE_ID}/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(`Notion API ${response.status}: ${payload.message || payload.code || "request failed"}`);
    }
    for (const queriedPage of payload.results || []) {
      // Data-source query currently returns only the title property for this
      // integration, so retrieve each page to obtain its complete properties.
      const page = await retrievePage(queriedPage.id);
      const props = page.properties || {};
      if (!propertyDiagnostics) {
        propertyDiagnostics = Object.fromEntries(
          Object.entries(props).map(([key, value]) => [key, {
            type: value?.type || typeof value,
            keys: value && typeof value === "object" ? Object.keys(value) : [],
            innerKeys: value && typeof value === "object" && value[value.type] && typeof value[value.type] === "object"
              ? Object.keys(value[value.type]) : [],
            arrayLength: Array.isArray(value?.[value?.type]) ? value[value.type].length :
              Array.isArray(value?.files) ? value.files.length : null
          }])
        );
      }
      const quote = readText(props[PROPERTIES.quote]).trim();
      if (!quote) continue;
      // Cloudflare Worker serves Notion images dynamically.
      // Keep an already-existing local copy only as a temporary fallback.
      // Never download new photos into GitHub during synchronization.
      const image = await findCachedImage(page.id);
      items.push({
        id: page.id,
        quote,
        work: readText(props[PROPERTIES.work]).trim(),
        role: readRole(props[PROPERTIES.role]).trim(),
        image,
        notionUrl: page.url || "",
        createdTime: page.created_time || ""
      });
    }
    cursor = payload.has_more ? payload.next_cursor : null;
  } while (cursor);

  // Existing cached photos are deliberately preserved.
  // This sync neither downloads new photos nor deletes old image files.

  const output = {
    ok: true,
    source: "notion",
    dataSourceName: "台词𝑳𝒊𝒏𝒆𝒔",
    retrievedAt: new Date().toISOString(),
    count: items.length,
    items
  };
  const target = path.join(process.cwd(), "data", "quotes.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(output, null, 2) + "\n", "utf8");
  const withWork = items.filter(item => item.work).length;
  const withRole = items.filter(item => item.role).length;
  const withImage = items.filter(item => item.image).length;
  console.log(`Synced ${items.length} quotes (work: ${withWork}, role: ${withRole}, image: ${withImage}) to data/quotes.json`);
  console.log("GitHub image downloads and automatic image deletion are disabled.");
}

main().catch(error => { console.error(error); process.exit(1); });
