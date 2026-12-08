# Anyee · Personal Book & Cinema Archive

Anyee is a local-first, responsive web app for collecting book excerpts and film dialogue, designing quote cards, and exporting images.

## Template library

- **Books:** Cat (6), Atmosphere (9), Journal (6), Magazine (6), Literature (9), Minimal (8).
- **Paper-page add-on:** Paper excerpts (3).
- **Film:** Ticket stubs (5), Cinematic quote posters (2).
- **Total:** 54 template variants across 9 selectable collections.

## Features in this build

- Separate book and film collection entry points.
- Optional fields and custom fields; blank fields are not rendered.
- Upload custom images, film stills, book covers and TTF/OTF/WOFF/WOFF2 fonts.
- Adjust colors, aspect ratios (including custom ratios), card radius, padding and body text size.
- Live preview and high-resolution PNG export.
- Local archive backed by IndexedDB, plus JSON backup and restore.
- A separate `widget.html` page for embedding in Notion or other iframe-capable tools. Query parameters can set `ratio`, `quote`, `source`, `label`, `bg` and `fg`.

## Run locally

Open `index.html` in a modern browser. For best results, serve the folder using a static server or deploy it to GitHub Pages, Cloudflare Pages or Netlify.

## Local storage and privacy

Saved cards, uploaded images and uploaded fonts are stored in the current browser's IndexedDB. No account or cloud database is used. Data does not sync across devices. Export the JSON backup regularly; clearing site data removes local records.

## Notion

`widget.html` is a standalone, static widget page and can be embedded using Notion's `/embed` block after the site is publicly hosted. Example:

`widget.html?ratio=4/5&quote=山不向我走来，我便向山走去。&source=《七根心简》&bg=f2efe5&fg=4a3938`

This version does not connect to a live Notion database. A real database integration requires a separate secure server-side proxy; never put a Notion integration secret in frontend code.

## Export

PNG export uses html2canvas from jsDelivr and therefore requires an internet connection for the library to load. The generated archive is static and does not require a build step.

## Visual fidelity note

The 54 template variants have distinct CSS structures and motifs. This is a functional first implementation, not yet a pixel-perfect reproduction of every reference card. Fine details such as hand-drawn cat illustrations, layered torn-paper assets, exact ticket perforations and cinematic photo placement should be refined against each reference image in subsequent passes.
