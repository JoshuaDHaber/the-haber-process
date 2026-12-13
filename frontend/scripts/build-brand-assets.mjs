// Rebuilds the brand assets from their sources, so none of them is a binary nobody can reproduce:
//   pwa/icon.svg, icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png   (the h mark, drawn below)
//   with --url: docs/screenshots/{board,game,model}.png (README) and pwa/og-image.png (link previews), captured from a running app.
//
// sharp and puppeteer-core are not project dependencies (a native image library and a browser driver, only needed here). Install them
// anywhere and point BRAND_TOOLS at that folder:
//   mkdir /tmp/brand-tools && (cd /tmp/brand-tools && npm i sharp puppeteer-core)
//   BRAND_TOOLS=/tmp/brand-tools node scripts/build-brand-assets.mjs --url http://localhost:8000
// Use a build served with real data (see the run-app-locally notes); the shots are signed out, in the light theme, with the intro card
// dismissed. CHROME overrides the Chrome path.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const pwa = path.join(here, "../pwa");
const req = createRequire(path.join(process.env.BRAND_TOOLS ?? here, "/"));
const sharp = req("sharp");
const url = process.argv.includes("--url") ? process.argv[process.argv.indexOf("--url") + 1].replace(/\/$/, "") : null;

// ---- the mark: a lowercase h, the arch its bell hump and the right leg the tail past the line (same drawing as components/Logo.tsx)
const FOREST = "#0f3d2e", CREAM = "#f4efe0", MUSTARD = "#f2c94c";
const glyph = (scale = 1) => `<g transform="translate(70 73) scale(${scale}) translate(-70 -70)" fill="none" stroke-width="18">
<path d="M44 22V112" stroke="${CREAM}"/><path d="M44 72C48 44 96 36 96 72" stroke="${CREAM}"/><path d="M96 70V112" stroke="${MUSTARD}"/></g>`;
const svg = (tile, scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 140 140">${tile}${glyph(scale)}</svg>`;
const rounded = `<rect width="140" height="140" rx="32" fill="${FOREST}"/>`;
const square = `<rect width="140" height="140" fill="${FOREST}"/>`; // full bleed: the OS applies its own mask
const png = (source, size, file) => sharp(Buffer.from(source), { density: 600 }).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(pwa, file));

const iconSvg = svg(rounded, 1);
fs.writeFileSync(path.join(pwa, "icon.svg"), iconSvg + "\n");
await png(iconSvg, 192, "icon-192.png");
await png(iconSvg, 512, "icon-512.png");
await png(svg(square, 0.8), 512, "icon-maskable-512.png"); // glyph inside the maskable safe zone
await png(svg(square, 0.9), 180, "apple-touch-icon.png");
console.log("icons written");

// ---- screenshots and the link-preview card, from a running app
if (url) {
  const puppeteer = req("puppeteer-core");
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true,
  });
  const shoot = async (route, w, h, prepare) => {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
    await page.evaluateOnNewDocument(() => { localStorage.setItem("theme", "light"); localStorage.setItem("intro-hidden", "1"); });
    await page.goto(url + route, { waitUntil: "networkidle2" });
    await page.waitForSelector(".topbar");
    if (prepare) await prepare(page);
    await page.evaluate(() => document.fonts.ready);
    await new Promise((r) => setTimeout(r, 1500));
    const buf = await page.screenshot({ type: "png" });
    await page.close();
    return buf;
  };
  const save = (buf, file) => sharp(buf).png({ compressionLevel: 9, palette: true, quality: 92 }).toFile(file);
  const shots = path.join(root, "docs/screenshots");
  const board = await shoot("/", 1600, 1075);
  await save(board, path.join(shots, "board.png"));
  const game = await shoot("/", 1600, 1250, async (page) => {
    // the slate's richest game, so the page shows props, a parlay and injuries rather than empty states
    await page.evaluate(() => {
      const links = [...document.querySelectorAll("button, a")].filter((e) => /Game overview/.test(e.textContent));
      const evProps = (e) => { for (let n = e; n; n = n.parentElement) { const m = n.textContent.match(/(\d+) \+EV props?/); if (m) return +m[1]; } return 0; };
      links.sort((x, y) => evProps(y) - evProps(x))[0]?.click();
    });
    await page.waitForSelector(".sec-tabs, .go-tabs");
  });
  await save(game, path.join(shots, "game.png"));
  await save(await shoot("/model", 1600, 1250), path.join(shots, "model.png"));
  console.log("screenshots written");

  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
  const data = (buf, mime) => `data:${mime};base64,${Buffer.from(buf).toString("base64")}`;
  const html = fs.readFileSync(path.join(here, "og-image.html"), "utf8")
    .replace("{{SHOT}}", data(board, "image/png")).replace("{{ICON}}", data(Buffer.from(iconSvg), "image/svg+xml"));
  await page.setContent(html, { waitUntil: "networkidle0" });
  await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
  await save(await page.screenshot({ type: "png" }), path.join(pwa, "og-image.png"));
  await browser.close();
  console.log("og-image written");
}
