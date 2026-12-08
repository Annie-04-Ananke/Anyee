const fs = require("node:fs/promises");
const path = require("node:path");

const TOKEN = process.env.NOTION_TOKEN;
const DATA_SOURCE_ID = "27f481e6-bf6e-8104-89c7-000b77108455";
const NOTION_VERSION = "2026-12-01";
const PROPERTIES = { quote: "句子", work: "剧名", role: "角色", image: "配图" };

if (!TOKEN) throw new Error("Missing NOTION_TOKEN environment secret.");

function readText(property) {
  if (!property) return "";
  const parts = property.type === "title" ? property.title :
    property.type === "rich_text" ? property.rich_text : [];
  return Array.isArray(parts) ? parts.map(part => part.plain_text || part.text?.content || "").join("") : "";
}

function readImage(property) {
  if (!property || property.type !== "files" || !Array.isArray(property.files)) return "";
  const file = property.files.find(item => item.type === "external" || item.type === "file");
  if (!file) return "";
  return file.type === "external" ? (file.external?.url || "") : (file.file?.url || "");
}

async function main() {
  const items = [];
  let cursor;
  do {
    const body = { page_size: 100, filter_properties: Object.values(PROPERTIES) };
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
    for (const page of payload.results || []) {
      const props = page.properties || {};
      const quote = readText(props[PROPERTIES.quote]).trim();
      if (!quote) continue;
      items.push({
        id: page.id,
        quote,
        work: readText(props[PROPERTIES.work]),
        role: props[PROPERTIES.role]?.type === "select" ? (props[PROPERTIES.role].select?.name || "") : "",
        image: readImage(props[PROPERTIES.image]),
        notionUrl: page.url || "",
        createdTime: page.created_time || ""
      });
    }
    cursor = payload.has_more ? payload.next_cursor : null;
  } while (cursor);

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
  console.log(`Synced ${items.length} Notion quotes to data/quotes.json`);
}

main().catch(error => { console.error(error); process.exit(1); });
