/**
 * @file Generate fixed-colour icons from the theme-aware favicon in src/app/icon.svg.
 * Keep the original SVG intact so browsers can respond to theme changes.
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = await readFile(path.join(root, "src/app/icon.svg"), "utf8");
const paths = source.match(/<path\b[^>]*>/g);
const glyph = paths?.[0].match(/\bd="([^"]+)"/)?.[1];
if (!source.includes('viewBox="0 0 64 64"') || paths?.length !== 1 || !glyph)
  throw new Error("Expected one filled path in the 64 × 64 app icon.");
const css = await readFile(path.join(root, "src/app/globals.css"), "utf8");

/**
 * Device icons have no page colour scheme. Use the light-theme pair for a
 * consistent opaque mark and fail if either token changes format.
 */
function themeColour(name) {
  const match = css.match(
    new RegExp(`--${name}:\\s*light-dark\\((#[\\da-f]{6}),\\s*#[\\da-f]{6}\\);`, "i"),
  );
  if (!match) throw new Error(`Could not read the theme colour for --${name}.`);
  return match[1];
}

const fill = themeColour("brand");
const ink = themeColour("accent-ink");

/**
 * Give opaque tiles room for a circular device mask. The 96-unit canvas keeps
 * the entire mark inside the central 80% diameter. Tab icons use all 64 units.
 */
function svg({ square = false, mask = false } = {}) {
  const viewBox = square ? "-16 -16 96 96" : "0 0 64 64";
  const background = square
    ? `<rect x="-16" y="-16" width="96" height="96" fill="${fill}"/>`
    : "";
  const colour = mask ? "#000" : square ? ink : fill;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${background}<path d="${glyph}" fill="${colour}"/></svg>\n`;
}

const iconDir = path.join(root, "public/icons");
await mkdir(iconDir, { recursive: true });
await writeFile(path.join(iconDir, "pinned-tab.svg"), svg({ mask: true }));
for (const [target, size, square] of [
  ["src/app/apple-icon.png", 180, true],
  ["public/icons/favicon-96.png", 96, false],
  ["public/icons/icon-192.png", 192, false],
  ["public/icons/icon-512.png", 512, false],
  ["public/icons/maskable-512.png", 512, true],
  ["public/icons/tile-144.png", 144, true],
  ["public/icons/tile-150.png", 150, true],
]) {
  await sharp(Buffer.from(svg({ square })))
    .resize(size, size)
    .png()
    .toFile(path.join(root, target));
}
// PNG frames in an ICO container support modern Windows and browser fallbacks.
const sizes = [16, 32, 48];
const frames = await Promise.all(
  sizes.map((size) =>
    sharp(Buffer.from(svg())).resize(size, size).png().toBuffer(),
  ),
);
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
frames.forEach((frame, index) => {
  const at = 6 + index * 16;
  header[at] = sizes[index];
  header[at + 1] = sizes[index];
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(frame.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += frame.length;
});
await writeFile(
  path.join(root, "src/app/favicon.ico"),
  Buffer.concat([header, ...frames]),
);
console.log(
  "Generated browser, Apple, Android, maskable and Windows icons from the logo glyph.",
);
