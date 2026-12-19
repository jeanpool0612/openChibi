/**
 * Generates 24-bit uncompressed Windows BMP assets for the NSIS installer:
 *   - apps/desktop/assets/nsis-sidebar.bmp (164 x 314 px)
 *   - apps/desktop/assets/nsis-header.bmp  (150 x 57 px)
 *
 * Style: Chibi Games minimalist black / white / blue palette (no neon).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const buildDir = resolve(scriptDir, "..", "build");

function buildChibiCatGroup() {
  return `
    <!-- Unified crisp white outer border -->
    <path d="M 52 104 C 118 108, 148 72, 134 28 C 124 -2, 102 6, 106 30"
      fill="none" stroke="#ffffff" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/>
    <g stroke="#ffffff" stroke-width="13" stroke-linejoin="round" stroke-linecap="round" fill="#0b0c10">
      <path d="M -78 24 C -96 76, -86 122, -46 130 L 42 130 C 82 122, 90 76, 72 24 Z"/>
      <path d="M -112 -46 L -126 -144 C -128 -154, -118 -160, -108 -154 L -36 -108 Z"/>
      <path d="M 112 -46 L 126 -144 C 128 -154, 118 -160, 108 -154 L 36 -108 Z"/>
      <ellipse cx="0" cy="-34" rx="126" ry="104"/>
    </g>
    <!-- Clean black silhouette fill -->
    <path d="M 52 104 C 118 108, 148 72, 134 28 C 124 -2, 102 6, 106 30"
      fill="none" stroke="#0b0c10" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
    <g fill="#0b0c10">
      <path d="M -78 24 C -96 76, -86 122, -46 130 L 42 130 C 82 122, 90 76, 72 24 Z"/>
      <path d="M -112 -46 L -126 -144 C -128 -154, -118 -160, -108 -154 L -36 -108 Z"/>
      <path d="M 112 -46 L 126 -144 C 128 -154, 118 -160, 108 -154 L 36 -108 Z"/>
      <ellipse cx="0" cy="-34" rx="126" ry="104"/>
    </g>
    <!-- Signature white inner right ear -->
    <path d="M 86 -72 L 106 -126 L 62 -98 Z" fill="#ffffff"/>
    <!-- Expressive white eyes -->
    <ellipse cx="-52" cy="-30" rx="34" ry="42" fill="#ffffff"/>
    <ellipse cx="42" cy="-26" rx="38" ry="46" fill="#ffffff"/>
    <!-- Pupils -->
    <ellipse cx="-48" cy="-28" rx="18" ry="26" fill="#0b0c10"/>
    <ellipse cx="40" cy="-24" rx="20" ry="29" fill="#0b0c10"/>
    <!-- Crisp eye highlights -->
    <circle cx="-55" cy="-40" r="6" fill="#ffffff"/>
    <circle cx="32" cy="-38" r="7" fill="#ffffff"/>
  `;
}

/** 164 x 314 px sidebar for NSIS Welcome & Finish pages */
function buildSidebarSvg() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
  <defs>
    <linearGradient id="sb-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0a0e1a"/>
      <stop offset="55%" stop-color="#11192e"/>
      <stop offset="100%" stop-color="#172447"/>
    </linearGradient>
    <linearGradient id="sb-accent" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#60a5fa"/>
      <stop offset="50%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#4f46e5"/>
    </linearGradient>
    <linearGradient id="sb-pill" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#4f46e5"/>
    </linearGradient>
  </defs>

  <!-- Base background -->
  <rect x="0" y="0" width="164" height="314" fill="url(#sb-bg)"/>

  <!-- Subtle architectural circles -->
  <circle cx="80" cy="112" r="66" fill="#1e3a8a" fill-opacity="0.22"/>
  <circle cx="80" cy="112" r="52" fill="#0d1324" stroke="#3b82f6" stroke-opacity="0.55" stroke-width="1.5"/>

  <!-- Top subtle bar -->
  <rect x="0" y="0" width="164" height="4" fill="url(#sb-pill)"/>

  <!-- Right crisp blue divider edge -->
  <rect x="161" y="0" width="3" height="314" fill="url(#sb-accent)"/>

  <!-- Chibi cat centered inside circular badge -->
  <g transform="translate(78, 118) scale(0.28)">
    ${buildChibiCatGroup()}
  </g>

  <!-- App title -->
  <text x="80" y="196" text-anchor="middle" fill="#ffffff"
    font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="0.2">Chibi Desk</text>

  <!-- Version pill -->
  <rect x="52" y="206" width="56" height="19" rx="9.5" fill="url(#sb-pill)"/>
  <text x="80" y="219" text-anchor="middle" fill="#ffffff"
    font-family="Segoe UI, Arial, sans-serif" font-size="10.5" font-weight="600">v0.2.0</text>

  <!-- Bottom divider + Chibi Games brand -->
  <line x1="26" y1="252" x2="134" y2="252" stroke="#3b82f6" stroke-opacity="0.4" stroke-width="1"/>
  <text x="80" y="274" text-anchor="middle" fill="#e2e8f0"
    font-family="Segoe UI, Arial, sans-serif" font-size="11.5" font-weight="700" letter-spacing="1.8">CHIBI GAMES</text>
  <text x="80" y="292" text-anchor="middle" fill="#93c5fd"
    font-family="Segoe UI, Arial, sans-serif" font-size="9.5" font-weight="400">IA 100 % local</text>
</svg>`;
}

/** 150 x 57 px right-aligned header for NSIS inner pages */
function buildHeaderSvg() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="150" height="57" viewBox="0 0 150 57">
  <defs>
    <linearGradient id="hd-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e3a8a"/>
    </linearGradient>
    <linearGradient id="hd-stripe" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#6366f1"/>
    </linearGradient>
  </defs>

  <!-- Pure white base to blend seamlessly into NSIS MUI2 header bar -->
  <rect x="0" y="0" width="150" height="57" fill="#ffffff"/>

  <!-- Sleek angled dark-blue panel on right -->
  <path d="M 16 0 L 150 0 L 150 57 L 0 57 Z" fill="url(#hd-bg)"/>
  <!-- Crisp blue diagonal accent edge -->
  <path d="M 13 0 L 18 0 L 2 57 L -3 57 Z" fill="url(#hd-stripe)"/>

  <!-- Chibi cat on the right side of header -->
  <g transform="translate(119, 30) scale(0.145)">
    ${buildChibiCatGroup()}
  </g>

  <!-- Compact brand text beside Chibi -->
  <text x="24" y="27" fill="#ffffff"
    font-family="Segoe UI, Arial, sans-serif" font-size="11.5" font-weight="700">Chibi Desk</text>
  <text x="24" y="41" fill="#93c5fd"
    font-family="Segoe UI, Arial, sans-serif" font-size="8.2" font-weight="600" letter-spacing="0.9">CHIBI GAMES</text>
</svg>`;
}

/** 380 x 150 px splash screen shown while the portable .exe unpacks */
function buildPortableSplashSvg() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="380" height="150" viewBox="0 0 380 150">
  <defs>
    <linearGradient id="sp-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0a0e1a"/>
      <stop offset="60%" stop-color="#11192e"/>
      <stop offset="100%" stop-color="#172447"/>
    </linearGradient>
    <linearGradient id="sp-bar" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#60a5fa"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="380" height="150" fill="url(#sp-bg)"/>
  <rect x="0" y="0" width="380" height="4" fill="url(#sp-bar)"/>
  <rect x="1" y="1" width="378" height="148" fill="none" stroke="#3b82f6" stroke-opacity="0.45" stroke-width="2"/>
  <circle cx="78" cy="76" r="46" fill="#0d1324" stroke="#3b82f6" stroke-opacity="0.6" stroke-width="1.5"/>
  <g transform="translate(76, 82) scale(0.25)">
    ${buildChibiCatGroup()}
  </g>
  <text x="146" y="60" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="700">Chibi Desk</text>
  <rect x="272" y="43" width="52" height="20" rx="10" fill="url(#sp-bar)"/>
  <text x="298" y="57" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="10.5" font-weight="600">v0.2.0</text>
  <text x="146" y="84" fill="#93c5fd" font-family="Segoe UI, Arial, sans-serif" font-size="12.5" font-weight="600">Modo portable · Iniciando…</text>
  <text x="146" y="106" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="10.5">Guardando tus datos en la carpeta data\\</text>
  <text x="146" y="128" fill="#64748b" font-family="Segoe UI, Arial, sans-serif" font-size="9.5" font-weight="600" letter-spacing="1.4">CHIBI GAMES · IA 100 % LOCAL</text>
</svg>`;
}

/**
 * Encodes an RGB raw pixel buffer (3 bytes/pixel, top-down) into an
 * uncompressed 24-bit Windows BMP (BI_RGB), which NSIS MUI2 requires.
 */
function encodeBmp24(rgbBuffer, width, height) {
  const rowSizeUnpadded = width * 3;
  const rowStride = (rowSizeUnpadded + 3) & ~3; // 4-byte aligned
  const pixelArraySize = rowStride * height;
  const fileHeaderSize = 14;
  const infoHeaderSize = 40;
  const pixelOffset = fileHeaderSize + infoHeaderSize;
  const fileSize = pixelOffset + pixelArraySize;

  const bmp = Buffer.alloc(fileSize);

  // BITMAPFILEHEADER (14 bytes)
  bmp.write("BM", 0, 2, "ascii");
  bmp.writeUInt32LE(fileSize, 2);
  bmp.writeUInt16LE(0, 6);
  bmp.writeUInt16LE(0, 8);
  bmp.writeUInt32LE(pixelOffset, 10);

  // BITMAPINFOHEADER (40 bytes)
  bmp.writeUInt32LE(infoHeaderSize, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22); // positive = bottom-up rows
  bmp.writeUInt16LE(1, 26); // planes
  bmp.writeUInt16LE(24, 28); // 24-bit BGR
  bmp.writeUInt32LE(0, 30); // BI_RGB (uncompressed)
  bmp.writeUInt32LE(pixelArraySize, 34);
  bmp.writeInt32LE(2835, 38); // ~72 DPI X
  bmp.writeInt32LE(2835, 42); // ~72 DPI Y
  bmp.writeUInt32LE(0, 46);
  bmp.writeUInt32LE(0, 50);

  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * rowSizeUnpadded;
    const dstRow = pixelOffset + y * rowStride;
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * 3;
      const d = dstRow + x * 3;
      bmp[d] = rgbBuffer[s + 2];     // B
      bmp[d + 1] = rgbBuffer[s + 1]; // G
      bmp[d + 2] = rgbBuffer[s];     // R
    }
  }

  return bmp;
}

async function renderBmp24(svgString, width, height, outputPath) {
  // Render at 2x then downsample with Lanczos for crisp anti-aliased vector edges
  const raw = await sharp(Buffer.from(svgString, "utf8"), { density: 144 })
    .resize(width, height, { kernel: "lanczos3" })
    .flatten({ background: "#ffffff" })
    .removeAlpha()
    .raw()
    .toBuffer();

  const bmp = encodeBmp24(raw, width, height);
  writeFileSync(outputPath, bmp);
  return { raw, bmpBytes: bmp.length };
}

async function main() {
  mkdirSync(buildDir, { recursive: true });
  const sidebarPath = join(buildDir, "nsis-sidebar.bmp");
  const headerPath = join(buildDir, "nsis-header.bmp");
  const splashPath = join(buildDir, "portable-splash.bmp");

  const sb = await renderBmp24(buildSidebarSvg(), 164, 314, sidebarPath);
  const hd = await renderBmp24(buildHeaderSvg(), 150, 57, headerPath);
  const sp = await renderBmp24(buildPortableSplashSvg(), 380, 150, splashPath);

  console.log(`Generated ${sidebarPath} (164x314, 24-bit BMP, ${sb.bmpBytes} bytes)`);
  console.log(`Generated ${headerPath} (150x57, 24-bit BMP, ${hd.bmpBytes} bytes)`);
  console.log(`Generated ${splashPath} (380x150, 24-bit BMP, ${sp.bmpBytes} bytes)`);
}

await main();
