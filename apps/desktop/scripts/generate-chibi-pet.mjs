import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(scriptDir, "..");
const outDir = join(desktopDir, "assets", "chibi-cat");
const clipsDir = join(outDir, "clips");

const CANVAS_W = 480;
const CANVAS_H = 520;
const FOOT_X = 240;
const FOOT_Y = 486;

// Source vector bounds (from chibi-base.svg viewBox 0 0 753 864, black bbox x:83..669 y:74..814)
const SRC_CX = 376;
const SRC_FOOT_Y = 814;
const BASE_SCALE = 0.485; // ~360px cat height inside 520px canvas -> plenty of room for jumps & tilts

const baseSvg = await readFile(join(scriptDir, "chibi-base.svg"), "utf8");
const silPath = matchRequired(baseSvg, /<path id="silhouette" d="([^"]+)"/, "silhouette");
const innerEarPath = matchRequired(baseSvg, /<path id="inner-ear" d="([^"]+)"/, "inner-ear");
const eyeLeftPaths = [...matchRequired(baseSvg, /<g id="eye-left">([\s\S]*?)<\/g>/, "eye-left").matchAll(/d="([^"]+)"/g)].map((m) => m[1]);
const eyeRightPaths = [...matchRequired(baseSvg, /<g id="eye-right">([\s\S]*?)<\/g>/, "eye-right").matchAll(/d="([^"]+)"/g)].map((m) => m[1]);

const [leftEyeOuter, leftPupil] = eyeLeftPaths;
const [rightEyeOuter, rightPupil] = eyeRightPaths;

// Exact eye centers in source coordinates (measured from original)
const LEFT_EYE = { cx: 173.9, cy: 343.9, rx: 79, ry: 128 };
const RIGHT_EYE = { cx: 369.7, cy: 399.2, rx: 106, ry: 127 };

function matchRequired(text, regex, label) {
  const m = text.match(regex);
  if (!m) throw new Error(`Missing ${label} in chibi-base.svg`);
  return m[1];
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sinWave(t) {
  return Math.sin(t * Math.PI * 2);
}

function renderEyes({
  eyeMode = "normal",
  blink = 0, // 0 = open, 1 = fully closed
  pupilDx = 0,
  pupilDy = 0,
  pupilScale = 1,
}) {
  if (eyeMode === "happy") {
    // Cheerful curved ^ ^ white eyes matching Chibi's clean minimalist style
    return `<g id="eyes-happy" fill="none" stroke="#FFFFFF" stroke-width="26" stroke-linecap="round" stroke-linejoin="round">
      <path d="M 118 358 Q 174 282 232 358"/>
      <path d="M 294 414 Q 370 328 450 414"/>
    </g>`;
  }

  if (eyeMode === "sleep") {
    // Soft resting curved u u white eyes
    return `<g id="eyes-sleep" fill="none" stroke="#FFFFFF" stroke-width="22" stroke-linecap="round" stroke-linejoin="round">
      <path d="M 118 340 Q 174 402 232 346"/>
      <path d="M 296 394 Q 370 462 448 400"/>
    </g>`;
  }

  if (eyeMode === "error") {
    // Crisp white X X eyes
    return `<g id="eyes-error" fill="none" stroke="#FFFFFF" stroke-width="26" stroke-linecap="round">
      <path d="M 124 290 L 224 398 M 224 290 L 124 398"/>
      <path d="M 312 342 L 430 456 M 430 342 L 312 456"/>
    </g>`;
  }

  // Normal / focused / blinking eyes
  const openY = Math.max(0.06, 1 - blink);
  const lidOverlay = eyeMode === "focused"
    ? `<g clip-path="url(#sil-clip)" fill="#0D0D0F">
        <rect x="70" y="190" width="210" height="104" transform="rotate(8 ${LEFT_EYE.cx} ${LEFT_EYE.cy})"/>
        <rect x="250" y="246" width="245" height="104" transform="rotate(-6 ${RIGHT_EYE.cx} ${RIGHT_EYE.cy})"/>
      </g>`
    : "";

  const leftPupilTx = `translate(${LEFT_EYE.cx + pupilDx} ${LEFT_EYE.cy + pupilDy}) scale(${pupilScale}) translate(${-LEFT_EYE.cx} ${-LEFT_EYE.cy})`;
  const rightPupilTx = `translate(${RIGHT_EYE.cx + pupilDx} ${RIGHT_EYE.cy + pupilDy}) scale(${pupilScale}) translate(${-RIGHT_EYE.cx} ${-RIGHT_EYE.cy})`;

  const leftScaleTx = openY < 0.999
    ? `translate(${LEFT_EYE.cx} ${LEFT_EYE.cy}) scale(1 ${openY.toFixed(3)}) translate(${-LEFT_EYE.cx} ${-LEFT_EYE.cy})`
    : "";
  const rightScaleTx = openY < 0.999
    ? `translate(${RIGHT_EYE.cx} ${RIGHT_EYE.cy}) scale(1 ${openY.toFixed(3)}) translate(${-RIGHT_EYE.cx} ${-RIGHT_EYE.cy})`
    : "";

  return `<g id="eyes-normal">
    <g ${leftScaleTx ? `transform="${leftScaleTx}"` : ""}>
      <path d="${leftEyeOuter}" fill="#FFFFFF"/>
      <path d="${leftPupil}" fill="#0D0D0F" transform="${leftPupilTx}"/>
    </g>
    <g ${rightScaleTx ? `transform="${rightScaleTx}"` : ""}>
      <path d="${rightEyeOuter}" fill="#FFFFFF"/>
      <path d="${rightPupil}" fill="#0D0D0F" transform="${rightPupilTx}"/>
    </g>
    ${lidOverlay}
  </g>`;
}

function buildFrameSvg(params = {}) {
  const {
    tx = 0,
    ty = 0,
    scaleX = 1,
    scaleY = 1,
    rotate = 0,
    pivotY = FOOT_Y,
    flipX = false,
    eyeMode = "normal",
    blink = 0,
    pupilDx = 0,
    pupilDy = 0,
    pupilScale = 1,
  } = params;

  const fx = flipX ? -1 : 1;
  // Transform chain: anchor feet at (FOOT_X, FOOT_Y), apply animation transform around pivot, then map source coords
  const animTransform = [
    `translate(${(FOOT_X + tx).toFixed(2)} ${(pivotY + ty).toFixed(2)})`,
    `rotate(${rotate.toFixed(2)})`,
    `scale(${(fx * scaleX).toFixed(4)} ${scaleY.toFixed(4)})`,
    `translate(0 ${(FOOT_Y - pivotY).toFixed(2)})`,
    `scale(${BASE_SCALE})`,
    `translate(${-SRC_CX} ${-SRC_FOOT_Y})`,
  ].join(" ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">
  <defs>
    <clipPath id="sil-clip"><path d="${silPath}"/></clipPath>
  </defs>
  <g transform="${animTransform}">
    <path d="${silPath}" fill="none" stroke="#FFFFFF" stroke-width="13" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="${silPath}" fill="#0D0D0F"/>
    <path d="${innerEarPath}" fill="#FFFFFF"/>
    ${renderEyes({ eyeMode, blink, pupilDx, pupilDy, pupilScale })}
  </g>
</svg>`;
}

async function renderSvgFrameRaw(svg) {
  const { data } = await sharp(Buffer.from(svg))
    .resize(CANVAS_W, CANVAS_H)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data;
}

async function writeAnimatedWebp(filePath, frameSvgs, delayMs, loop = 0) {
  const frameBuffers = await Promise.all(frameSvgs.map(renderSvgFrameRaw));
  const stacked = Buffer.concat(frameBuffers);
  await sharp(stacked, {
    raw: {
      width: CANVAS_W,
      height: CANVAS_H * frameBuffers.length,
      channels: 4,
      pageHeight: CANVAS_H,
    },
    limitInputPixels: false,
  })
    .webp({
      quality: 88,
      alphaQuality: 95,
      effort: 4,
      loop,
      delay: Array.isArray(delayMs) ? delayMs : frameBuffers.map(() => delayMs),
    })
    .toFile(filePath);
}

function blinkEnvelope(t, center, width = 0.08) {
  const d = Math.abs(t - center);
  if (d >= width) return 0;
  return Math.cos((d / width) * Math.PI * 0.5) ** 2;
}

function generateClipFrames(spec) {
  const frames = [];
  for (let i = 0; i < spec.frames; i++) {
    const t = i / spec.frames; // [0, 1)
    frames.push(buildFrameSvg(spec.frame(t, i)));
  }
  return frames;
}

const clipSpecs = {
  idle: {
    frames: 36,
    delayMs: 55,
    frame: (t) => {
      const breathe = sinWave(t);
      const blink = blinkEnvelope(t, 0.72, 0.075);
      return {
        scaleX: 1 - breathe * 0.014,
        scaleY: 1 + breathe * 0.022,
        rotate: sinWave(t) * 0.9,
        blink,
        pupilDx: Math.sin(t * Math.PI * 2) * 3,
      };
    },
  },
  "idle-curious": {
    frames: 36,
    delayMs: 55,
    frame: (t) => {
      const sway = sinWave(t);
      const blink = Math.max(blinkEnvelope(t, 0.25, 0.06), blinkEnvelope(t, 0.42, 0.06));
      return {
        scaleX: 1 - Math.abs(sway) * 0.01,
        scaleY: 1 + Math.abs(sway) * 0.015,
        rotate: sway * 4.2,
        blink,
        pupilDx: sway * 11,
        pupilDy: -Math.abs(sway) * 4,
      };
    },
  },
  "walk-left": {
    frames: 18,
    delayMs: 42,
    frame: (t) => {
      // Energetic cute hop cycle
      const hop = Math.abs(Math.sin(t * Math.PI * 2));
      const squash = hop < 0.2 ? (0.2 - hop) * 0.35 : 0;
      const stretch = hop > 0.4 ? (hop - 0.4) * 0.09 : 0;
      return {
        ty: -hop * 28,
        scaleX: 1 + squash - stretch * 0.5,
        scaleY: 1 - squash + stretch,
        rotate: -3.5 + Math.cos(t * Math.PI * 2) * 3.5,
        pupilDx: -8,
      };
    },
  },
  "walk-right": {
    frames: 18,
    delayMs: 42,
    frame: (t) => {
      const hop = Math.abs(Math.sin(t * Math.PI * 2));
      const squash = hop < 0.2 ? (0.2 - hop) * 0.35 : 0;
      const stretch = hop > 0.4 ? (hop - 0.4) * 0.09 : 0;
      return {
        flipX: true,
        ty: -hop * 28,
        scaleX: 1 + squash - stretch * 0.5,
        scaleY: 1 - squash + stretch,
        rotate: 3.5 - Math.cos(t * Math.PI * 2) * 3.5,
        pupilDx: -8,
      };
    },
  },
  listening: {
    frames: 28,
    delayMs: 55,
    frame: (t) => {
      const breathe = sinWave(t);
      const blink = blinkEnvelope(t, 0.8, 0.07);
      return {
        scaleX: 1 - breathe * 0.012,
        scaleY: 1 + breathe * 0.02 + 0.015,
        rotate: -3.2 + breathe * 1.1,
        blink,
        pupilDy: -7,
        pupilScale: 1.05,
      };
    },
  },
  processing: {
    frames: 32,
    delayMs: 55,
    frame: (t) => {
      const wave = sinWave(t);
      const blink = blinkEnvelope(t, 0.55, 0.07);
      return {
        ty: -Math.abs(wave) * 4,
        scaleX: 1 - wave * 0.012,
        scaleY: 1 + wave * 0.018,
        rotate: 4.5 + wave * 2.2,
        blink,
        pupilDx: Math.sin(t * Math.PI * 2) * 14,
        pupilDy: -16,
      };
    },
  },
  speaking: {
    frames: 20,
    delayMs: 45,
    frame: (t) => {
      const bounce = Math.abs(Math.sin(t * Math.PI * 2));
      return {
        ty: -bounce * 10,
        scaleX: 1 + (1 - bounce) * 0.028 - bounce * 0.015,
        scaleY: 1 - (1 - bounce) * 0.025 + bounce * 0.03,
        rotate: Math.sin(t * Math.PI * 2) * 2.8,
        blink: blinkEnvelope(t, 0.85, 0.08),
      };
    },
  },
  focusing: {
    frames: 32,
    delayMs: 60,
    frame: (t) => {
      const breathe = sinWave(t);
      return {
        eyeMode: "focused",
        scaleX: 1 - breathe * 0.01,
        scaleY: 1 + breathe * 0.014,
        rotate: -1.5,
      };
    },
  },
  resting: {
    frames: 40,
    delayMs: 65,
    frame: (t) => {
      const breathe = sinWave(t);
      return {
        eyeMode: "sleep",
        ty: 8,
        scaleX: 1.045 + breathe * 0.022,
        scaleY: 0.94 - breathe * 0.025,
        rotate: 1.5,
      };
    },
  },
  greet: {
    frames: 24,
    delayMs: 42,
    frame: (t) => {
      // Anticipation squish -> joyful hop with happy eyes -> soft landing
      if (t < 0.18) {
        const k = t / 0.18;
        return { scaleX: 1 + k * 0.08, scaleY: 1 - k * 0.08 };
      }
      if (t < 0.72) {
        const k = (t - 0.18) / 0.54;
        const arc = Math.sin(k * Math.PI);
        return {
          eyeMode: "happy",
          ty: -arc * 42,
          scaleX: 1 - arc * 0.04,
          scaleY: 1 + arc * 0.06,
          rotate: Math.sin(k * Math.PI * 2) * 5,
        };
      }
      const k = (t - 0.72) / 0.28;
      const rebound = Math.sin(k * Math.PI);
      return {
        eyeMode: k < 0.5 ? "happy" : "normal",
        scaleX: 1 + rebound * 0.06,
        scaleY: 1 - rebound * 0.06,
      };
    },
  },
  acknowledge: {
    frames: 20,
    delayMs: 42,
    frame: (t) => {
      const dip = Math.sin(t * Math.PI);
      return {
        eyeMode: t > 0.2 && t < 0.78 ? "happy" : "normal",
        ty: dip * 8,
        scaleX: 1 + dip * 0.05,
        scaleY: 1 - dip * 0.06,
        rotate: -dip * 5,
      };
    },
  },
  celebrate: {
    frames: 32,
    delayMs: 40,
    frame: (t) => {
      // Enthusiastic double jump with happy eyes!
      const jump = Math.abs(Math.sin(t * Math.PI * 2));
      const squash = jump < 0.16 ? (0.16 - jump) * 0.45 : 0;
      return {
        eyeMode: "happy",
        ty: -jump * 48,
        scaleX: 1 + squash - jump * 0.04,
        scaleY: 1 - squash + jump * 0.07,
        rotate: Math.sin(t * Math.PI * 4) * 6.5,
      };
    },
  },
  error: {
    frames: 24,
    delayMs: 42,
    frame: (t) => {
      const decay = 1 - t;
      const shake = Math.sin(t * Math.PI * 6) * 14 * decay;
      return {
        eyeMode: t < 0.85 ? "error" : "normal",
        tx: shake,
        rotate: shake * 0.4,
        scaleX: 1 + decay * 0.03,
        scaleY: 1 - decay * 0.03,
      };
    },
  },
  eat: {
    frames: 28,
    delayMs: 45,
    frame: (t) => {
      // Three happy little munch bounces
      const chomp = Math.abs(Math.sin(t * Math.PI * 3));
      return {
        eyeMode: "happy",
        ty: -chomp * 10,
        scaleX: 1 + (1 - chomp) * 0.06,
        scaleY: 1 - (1 - chomp) * 0.06,
        rotate: Math.sin(t * Math.PI * 3) * 2.5,
      };
    },
  },
  petted: {
    frames: 32,
    delayMs: 50,
    frame: (t) => {
      const env = Math.sin(t * Math.PI);
      const purr = Math.sin(t * Math.PI * 6) * env;
      return {
        eyeMode: "happy",
        ty: env * 6,
        scaleX: 1 + env * 0.08 + purr * 0.015,
        scaleY: 1 - env * 0.08 - purr * 0.015,
        rotate: Math.sin(t * Math.PI * 2) * 4 * env,
      };
    },
  },
  held: {
    frames: 24,
    delayMs: 45,
    frame: (t) => {
      // Gentle playful pendulum swing around head/ears
      const swing = sinWave(t);
      return {
        pivotY: 145,
        ty: -12,
        rotate: swing * 8.5,
        scaleX: 0.97,
        scaleY: 1.04,
        pupilDx: -swing * 10,
        pupilDy: 6,
      };
    },
  },
};

await mkdir(clipsDir, { recursive: true });

// Generate static neutral thumbnail.webp
const thumbSvg = buildFrameSvg({});
await sharp(Buffer.from(thumbSvg))
  .resize(CANVAS_W, CANVAS_H)
  .webp({ quality: 92, alphaQuality: 98 })
  .toFile(join(outDir, "thumbnail.webp"));

// Generate all animated clips
const clipsManifest = {};
for (const [name, spec] of Object.entries(clipSpecs)) {
  const svgs = generateClipFrames(spec);
  const relFile = `clips/${name}.webp`;
  await writeAnimatedWebp(join(outDir, relFile), svgs, spec.delayMs, 0);
  clipsManifest[name] = { file: relFile, frames: spec.frames };
  console.log(`Generated ${relFile} (${spec.frames} frames)`);
}

const animationsManifest = {
  idle: { play: "loop", loop: "idle" },
  "idle-curious": { play: "loop", loop: "idle-curious" },
  "walk-left": { play: "loop", loop: "walk-left" },
  "walk-right": { play: "loop", loop: "walk-right" },
  listening: { play: "loop", loop: "listening" },
  processing: { play: "loop", loop: "processing" },
  speaking: { play: "loop", loop: "speaking" },
  focusing: { play: "loop", loop: "focusing" },
  resting: { play: "loop", loop: "resting" },
  greet: { play: "once", clip: "greet" },
  acknowledge: { play: "once", clip: "acknowledge" },
  celebrate: { play: "once", clip: "celebrate" },
  error: { play: "once", clip: "error" },
  eat: { play: "once", clip: "eat" },
  petted: { play: "once", clip: "petted" },
  held: { play: "loop", loop: "held" },
};

const petJson = {
  format: "motion",
  version: 2,
  id: "chibi-cat-motion",
  displayName: "Chibi",
  description: "El gato minimalista de Chibi Games, siempre listo para acompañarte en tu escritorio.",
  geometry: {
    width: CANVAS_W,
    height: CANVAS_H,
    pixelsPerUnit: 2.25,
    footAnchor: { x: FOOT_X, y: FOOT_Y },
  },
  clips: clipsManifest,
  animations: animationsManifest,
  bindings: {
    idle: [
      { animation: "idle", weight: 3 },
      { animation: "idle-curious", weight: 1 },
    ],
    movement: {
      left: "walk-left",
      right: "walk-right",
    },
    states: {
      listening: [{ animation: "listening" }],
      processing: [{ animation: "processing" }],
      speaking: [{ animation: "speaking" }],
      focusing: [{ animation: "focusing" }],
      resting: [{ animation: "resting" }],
    },
    actions: {
      greet: [{ animation: "greet" }],
      acknowledge: [{ animation: "acknowledge" }],
      celebrate: [{ animation: "celebrate" }],
      error: [{ animation: "error" }],
      eat: [{ animation: "eat" }],
      petted: [{ animation: "petted" }],
    },
    held: "held",
  },
};

await writeFile(join(outDir, "pet.json"), `${JSON.stringify(petJson, null, 2)}\n`, "utf8");
console.log("Wrote apps/desktop/assets/chibi-cat/pet.json");
