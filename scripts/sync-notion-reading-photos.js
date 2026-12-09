const fs = require("node:fs/promises");
const path = require("node:path");

const TOKEN = process.env.NOTION_TOKEN;
const DATA_SOURCE_ID = "344481e6-bf6e-806a-a88d-000b68032829";
const NOTION_VERSION = "2026-12-01";
const PHOTO_PROPERTY = "札记";
const TITLE_PROPERTY = "名称";
const ROOT = process.cwd();
const IMAGE_DIR = path.join(ROOT, "assets", "reading-photos");

if (!TOKEN) throw new Error("Missing NOTION_TOKEN environment secret.");

function text(parts) {
  if (!Array.isArray(parts)) return "";
  return parts.map(part => part?.plain_text || part?.text?.content || "").join("");
}
function titleOf(property) {
  if (!property) return "";
  if (typeof property === "string") return property;
  return text(property.title || property.rich_text || property.text || []);
}
function photoFiles(property) {
  if (!property) return [];
  let files = property.files || property.file || [];
  if (!Array.isArray(files)) files = files ? [files] : [];
  return files.filter(file => file && (file.type === "file" || file.type === "external" || file.file?.url || file.external?.url || file.url));
}
function captionOf(file) {
  const caption = text(file.caption || []);
  if (caption.trim()) return caption.trim();
  if (typeof file.alt === "string" && file.alt.trim()) return file.alt.trim();
  return "";
}
async function retrievePage(pageId) {
  const response = await fetch("https://api.notion.com/v1/pages/" + pageId, {
    headers: { Authorization: "Bearer " + TOKEN, "Notion-Version": NOTION_VERSION }
  });
  const payload = await response.json();
  if (!response.ok) throw new Error("Notion page retrieve " + response.status + ": " + (payload.message || payload.code || "request failed"));
  return payload;
}
async function cachedPath(pageId, index) {
  const names = await fs.readdir(IMAGE_DIR).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error));
  const prefix = pageId + "-" + index + ".";
  const found = names.find(name => name.startsWith(prefix) && /\.(jpg|png|webp|gif|avif)$/i.test(name));
  return found ? "./assets/reading-photos/" + found : "";
}
function extensionFrom(contentType, bytes) {
  const types = { "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp", "image/gif":"gif", "image/avif":"avif" };
  let ext = types[contentType];
  if (ext) return ext;
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpg";
  if (bytes.length >= 8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "png";
  if (bytes.length >= 12 && bytes.subarray(0,4).toString() === "RIFF" && bytes.subarray(8,12).toString() === "WEBP") return "webp";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0,6).toString("ascii"))) return "gif";
  if (bytes.length >= 12 && bytes.subarray(4,8).toString() === "ftyp" && /^(avif|avis)$/.test(bytes.subarray(8,12).toString())) return "avif";
  return "";
}
async function downloadPhoto(pageId, index, file) {
  const url = file.type === "external" ? file.external?.url : file.file?.url || file.url;
  if (!url) return await cachedPath(pageId, index);
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error("HTTP " + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 15 * 1024 * 1024) throw new Error("empty or oversized image");
    const ext = extensionFrom((response.headers.get("content-type") || "").split(";")[0].toLowerCase(), bytes);
    if (!ext) throw new Error("unsupported image format");
    await fs.mkdir(IMAGE_DIR, { recursive: true });
    const filename = pageId + "-" + index + "." + ext;
    await fs.writeFile(path.join(IMAGE_DIR, filename), bytes);
    return "./assets/reading-photos/" + filename;
  } catch (error) {
    console.warn("Could not refresh photo " + pageId + "-" + index + ": " + error.message);
    return await cachedPath(pageId, index);
  }
}
async function main() {
  await fs.mkdir(IMAGE_DIR, { recursive: true });
  const items = [];
  const usedPaths = new Set();
  let cursor = null;
  let pages = 0;
  do {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const response = await fetch("https://api.notion.com/v1/data_sources/" + DATA_SOURCE_ID + "/query", {
      method: "POST",
      headers: { Authorization: "Bearer " + TOKEN, "Notion-Version": NOTION_VERSION, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const payload = await response.json();
    if (!response.ok) throw new Error("Notion query " + response.status + ": " + (payload.message || payload.code || "request failed"));
    for (const row of payload.results || []) {
      const page = await retrievePage(row.id);
      pages++;
      const props = page.properties || {};
      const bookTitle = titleOf(props[TITLE_PROPERTY]).trim() || "未命名图书";
      const photos = photoFiles(props[PHOTO_PROPERTY]);
      for (let i = 0; i < photos.length; i++) {
        const image = await downloadPhoto(page.id, i, photos[i]);
        if (!image) continue;
        if (image.startsWith("./assets/reading-photos/")) usedPaths.add(image.slice(2));
        items.push({
          id: page.id + "-" + i,
          pageId: page.id,
          title: bookTitle,
          image,
          alt: captionOf(photos[i]),
          notionUrl: page.url || ""
        });
      }
    }
    cursor = payload.has_more ? payload.next_cursor : null;
  } while (cursor);

  const entries = await fs.readdir(IMAGE_DIR, { withFileTypes: true });
  const owned = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-\d+\.(jpg|png|webp|gif|avif)$/i;
  for (const entry of entries) {
    if (entry.isFile() && owned.test(entry.name) && !usedPaths.has("assets/reading-photos/" + entry.name)) {
      await fs.unlink(path.join(IMAGE_DIR, entry.name));
    }
  }

  const output = { ok:true, source:"notion", dataSourceName:"阅读计划", photoProperty:PHOTO_PROPERTY,
    retrievedAt:new Date().toISOString(), pageCount:pages, count:items.length, items };
  const target = path.join(ROOT, "data", "reading-photos.json");
  await fs.mkdir(path.dirname(target), { recursive:true });
  await fs.writeFile(target, JSON.stringify(output, null, 2) + "\n", "utf8");
  console.log("Synced " + items.length + " reading-note photo(s) from " + pages + " book page(s).");
}
main().catch(error => { console.error(error); process.exit(1); });
