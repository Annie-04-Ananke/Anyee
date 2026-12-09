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

async function cacheNotionImage(pageId, imageUrl) {
  if (!imageUrl) return "";
  // Notion-hosted file URLs are signed and expire quickly. Download them
  // during the sync and serve a stable same-origin copy from GitHub Pages.
  // If a refresh fails, retain the previously cached copy rather than
  // dropping a working image because of a temporary network problem.
  let parsed;
  try { parsed = new URL(imageUrl); } catch { return await findCachedImage(pageId); }
  const isNotionFile = parsed.hostname === "prod-files-secure.s3.us-west-2.amazonaws.com" ||
    parsed.hostname.endsWith(".amazonaws.com") && parsed.searchParams.has("X-Amz-Expires");
  if (!isNotionFile) return imageUrl;

  const response = await fetch(imageUrl);
  if (!response.ok) {
    console.warn(`Image download failed for ${pageId}: HTTP ${response.status}`);
    return await findCachedImage(pageId);
  }
  const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const extensions = {
    "image/jpeg":"jpg",
    "image/png":"png",
    "image/webp":"webp",
    "image/gif":"gif",
    "image/avif":"avif"
  };
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 12 * 1024 * 1024) {
    console.warn(`Skipping empty or oversized image for ${pageId}`);
    return await findCachedImage(pageId);
  }

  // Some Notion file responses return a generic "image" content type.
  // Detect the actual format from the file signature in that case.
  let extension = extensions[contentType];
  if (!extension) {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) extension = "jpg";
    else if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) extension = "png";
    else if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))) extension = "gif";
    else if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") extension = "webp";
    else if (bytes.length >= 12 && bytes.subarray(4, 8).toString("ascii") === "ftyp" && /^(avif|avis)$/.test(bytes.subarray(8, 12).toString("ascii"))) extension = "avif";
  }
  if (!extension) {
    console.warn(`Skipping unsupported image type for ${pageId}: ${contentType || "unknown"}`);
    return await findCachedImage(pageId);
  }
  const relativePath = `assets/quotes/${pageId}.${extension}`;
  const targetPath = path.join(process.cwd(), relativePath);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, bytes);
  return `./${relativePath}`;
}

async function removeOrphanedCachedImages(usedImagePaths) {
  const directory = path.join(process.cwd(), "assets", "quotes");
  let entries = [];
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }

  // Only remove files created by this sync script (Notion page UUID + image extension).
  const ownedImageName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|avif)$/i;
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !ownedImageName.test(entry.name)) continue;
    const relativePath = `assets/quotes/${entry.name}`;
    if (usedImagePaths.has(relativePath)) continue;
    await fs.unlink(path.join(directory, entry.name));
    removed++;
    console.log(`Removed orphaned cached image: ${relativePath}`);
  }
  return removed;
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
      const sourceImage = readImage(props[PROPERTIES.image]);
      const image = await cacheNotionImage(page.id, sourceImage);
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

  // Cleanup runs only after every Notion query page and full page retrieval
  // completed successfully. Failed image refreshes retain the prior cache.
  const usedImagePaths = new Set(
    items
      .filter(item => item.image.startsWith("./assets/quotes/"))
      .map(item => item.image.replace(/^\.\//, ""))
  );
  const removedImages = await removeOrphanedCachedImages(usedImagePaths);
  console.log(`Removed ${removedImages} orphaned cached image(s).`);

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
  console.log("Image cleanup completed only after the full Notion query succeeded.");
}

main().catch(error => { console.error(error); process.exit(1); });
