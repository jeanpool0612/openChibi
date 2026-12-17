/**
 * Generates Chibi Desk brand icons (app-icon.png, app-icon.ico, tray-icon.png,
 * openpets-logo.webp, onboarding-logo.webp) in Chibi Games' minimalist
 * black-and-white + indigo accent style (no neon).
 */
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const assetsDir = resolve(scriptDir, "..", "assets");

function buildAppIconSvg(size = 512) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#11141c"/>
      <stop offset="100%" stop-color="#1b2234"/>
    </linearGradient>
    <linearGradient id="ring" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#6366f1"/>
    </linearGradient>
  </defs>
  <!-- Rounded square badge -->
  <rect x="20" y="20" width="472" height="472" rx="112" fill="url(#bg)" stroke="url(#ring)" stroke-width="14"/>
  <!-- Minimal Chibi Cat silhouette with thin crisp white border -->
  <g transform="translate(248, 274)">
    <!-- Unified white outer stroke (tail + body + ears + head) -->
    <path d="M 52 104 C 118 108, 148 72, 134 28 C 124 -2, 102 6, 106 30"
      fill="none" stroke="#ffffff" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/>
    <g stroke="#ffffff" stroke-width="12" stroke-linejoin="round" stroke-linecap="round" fill="#0b0c10">
      <path d="M -78 24 C -96 76, -86 122, -46 130 L 42 130 C 82 122, 90 76, 72 24 Z"/>
      <path d="M -112 -46 L -126 -144 C -128 -154, -118 -160, -108 -154 L -36 -108 Z"/>
      <path d="M 112 -46 L 126 -144 C 128 -154, 118 -160, 108 -154 L 36 -108 Z"/>
      <ellipse cx="0" cy="-34" rx="126" ry="104"/>
    </g>
    <!-- Clean black silhouette fill over all joins -->
    <path d="M 52 104 C 118 108, 148 72, 134 28 C 124 -2, 102 6, 106 30"
      fill="none" stroke="#0b0c10" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
    <g fill="#0b0c10">
      <path d="M -78 24 C -96 76, -86 122, -46 130 L 42 130 C 82 122, 90 76, 72 24 Z"/>
      <path d="M -112 -46 L -126 -144 C -128 -154, -118 -160, -108 -154 L -36 -108 Z"/>
      <path d="M 112 -46 L 126 -144 C 128 -154, 118 -160, 108 -154 L 36 -108 Z"/>
      <ellipse cx="0" cy="-34" rx="126" ry="104"/>
    </g>
    <!-- White inner right ear (signature Chibi detail) -->
    <path d="M 86 -72 L 106 -126 L 62 -98 Z" fill="#ffffff"/>
    <!-- Big expressive white eyes -->
    <ellipse cx="-52" cy="-30" rx="34" ry="42" fill="#ffffff"/>
    <ellipse cx="42" cy="-26" rx="38" ry="46" fill="#ffffff"/>
    <!-- Pupils -->
    <ellipse cx="-48" cy="-28" rx="18" ry="26" fill="#0b0c10"/>
    <ellipse cx="40" cy="-24" rx="20" ry="29" fill="#0b0c10"/>
    <!-- Tiny crisp eye shine -->
    <circle cx="-55" cy="-40" r="6" fill="#ffffff"/>
    <circle cx="32" cy="-38" r="7" fill="#ffffff"/>
  </g>
</svg>`;
}

function buildTrayIconSvg(size = 64) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <g transform="translate(32, 36)">
    <g stroke="#ffffff" stroke-width="4.5" stroke-linejoin="round" fill="#0b0c10">
      <path d="M -21 -6 L -24 -27 C -24 -29, -22 -30, -20 -28 L -6 -18 Z"/>
      <path d="M 21 -6 L 24 -27 C 24 -29, 22 -30, 20 -28 L 6 -18 Z"/>
      <ellipse cx="0" cy="-2" rx="24" ry="20"/>
    </g>
    <g fill="#0b0c10">
      <path d="M -21 -6 L -24 -27 C -24 -29, -22 -30, -20 -28 L -6 -18 Z"/>
      <path d="M 21 -6 L 24 -27 C 24 -29, 22 -30, 20 -28 L 6 -18 Z"/>
      <ellipse cx="0" cy="-2" rx="24" ry="20"/>
    </g>
    <path d="M 16 -10 L 20 -23 L 11 -16 Z" fill="#ffffff"/>
    <ellipse cx="-10" cy="-1" rx="6.8" ry="8.4" fill="#ffffff"/>
    <ellipse cx="8.5" cy="0" rx="7.6" ry="9.2" fill="#ffffff"/>
    <ellipse cx="-9.2" cy="-0.5" rx="3.5" ry="5.2" fill="#0b0c10"/>
    <ellipse cx="8" cy="0.4" rx="4" ry="5.8" fill="#0b0c10"/>
  </g>
</svg>`;
}

/** Builds a valid Windows multi-resolution ICO containing PNG frames. */
function buildIcoFromPngBuffers(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = 6 + frames.length * 16;
  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 0);
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 1);
    entry.writeUInt8(0, 2); // palette
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(frame.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += frame.data.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...frames.map((frame) => frame.data)]);
}

async function main() {
  const appSvg = Buffer.from(buildAppIconSvg(512), "utf8");
  const traySvg = Buffer.from(buildTrayIconSvg(64), "utf8");

  const appPng512 = await sharp(appSvg).resize(512, 512).png().toBuffer();
  writeFileSync(join(assetsDir, "app-icon.png"), appPng512);

  const logoWebp = await sharp(appSvg).resize(256, 256).webp({ quality: 92 }).toBuffer();
  writeFileSync(join(assetsDir, "openpets-logo.webp"), logoWebp);
  writeFileSync(join(assetsDir, "onboarding-logo.webp"), logoWebp);

  const trayPng = await sharp(traySvg).resize(64, 64).png().toBuffer();
  writeFileSync(join(assetsDir, "tray-icon.png"), trayPng);

  const icoSizes = [16, 32, 48, 256];
  const icoFrames = [];
  for (const size of icoSizes) {
    const data = await sharp(appSvg).resize(size, size).png().toBuffer();
    icoFrames.push({ size, data });
  }
  writeFileSync(join(assetsDir, "app-icon.ico"), buildIcoFromPngBuffers(icoFrames));

  console.log("Generated Chibi Desk branding icons in", assetsDir);
}

await main();
