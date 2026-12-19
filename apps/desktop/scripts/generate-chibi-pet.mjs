import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(scriptDir, "..");
const outDir = join(desktopDir, "assets", "chibi-cat");
const clipsDir = join(outDir, "clips");

// Carefully calibrated for OpenPets' Motion layout envelope (defaultPetWindowSize = 340x420, hitPadding = 8):
// logicalWidth = 480 / 2.0 = 240, logicalHeight = 520 / 2.0 = 260,
// anchorY = 508 / 2.0 = 254 => (logicalHeight - anchorY) = 6 => maxFit = 8 / 6 = 1.333 > 1.25 (Huge)!
// Result: XS (0.35), Small (0.5), Medium (0.75), Large (1.0), and Huge (1.25) all scale smoothly without capping.
const CANVAS_W = 480;
const CANVAS_H = 520;
const PIXELS_PER_UNIT = 2.0;
const FOOT_X = 240;
const FOOT_Y = 508;

// Source coordinate space is 753x864 (matching chibi-base.svg).
// Cat silhouette height in source coords is ~740 (y: 74..814).
// BASE_SCALE = 0.56 => ~414px cat height inside 520px canvas -> fills canvas nicely and looks bigger & crisper!
const SRC_CX = 376;
const SRC_FOOT_Y = 814;
const BASE_SCALE = 0.56;
const BORDER_STROKE = 11.5; // ~1.5px crisp white outline at desktop scale

const baseSvg = await readFile(join(scriptDir, "chibi-base.svg"), "utf8");
const innerEarPath = matchRequired(baseSvg, /<path id="inner-ear" d="([^"]+)"/, "inner-ear");
const eyeLeftPaths = [...matchRequired(baseSvg, /<g id="eye-left">([\s\S]*?)<\/g>/, "eye-left").matchAll(/d="([^"]+)"/g)].map((m) => m[1]);
const eyeRightPaths = [...matchRequired(baseSvg, /<g id="eye-right">([\s\S]*?)<\/g>/, "eye-right").matchAll(/d="([^"]+)"/g)].map((m) => m[1]);

const [leftEyeOuter, leftPupil] = eyeLeftPaths;
const [rightEyeOuter, rightPupil] = eyeRightPaths;

const LEFT_EYE = { cx: 173.9, cy: 343.9 };
const RIGHT_EYE = { cx: 369.7, cy: 399.2 };

// Clean modular silhouette paths matching the exact original Chibi proportions (753x864 source space)
// Head (includes smooth chubby cheeks & forehead; ears are separate animated sub-shapes so they can twitch!)
const HEAD_CORE_PATH =
  "M 118 228 "
  + "C 155 152, 240 132, 355 156 "
  + "C 448 176, 512 222, 534 300 "
  + "C 554 374, 522 468, 444 516 "
  + "C 356 568, 226 558, 146 492 "
  + "C 86 442, 68 330, 118 228 Z";

// Left ear (top-left, iconic rounded triangular Chibi ear)
const LEFT_EAR_PATH =
  "M 164 218 "
  + "C 192 146, 250 92, 298 76 "
  + "C 324 68, 344 92, 358 148 "
  + "C 366 178, 360 198, 336 206 "
  + "C 278 226, 198 242, 164 218 Z";

// Right ear (pointing right-upward, houses the white inner ear triangle; deep root overlap avoids any seam notch on ear twitch)
const RIGHT_EAR_PATH =
  "M 392 186 "
  + "C 482 188, 586 216, 624 258 "
  + "C 640 276, 632 328, 594 378 "
  + "C 558 428, 506 472, 466 486 "
  + "C 420 442, 396 290, 392 186 Z";

// Sitting torso + cute front paws (faithful to original sitting Chibi silhouette)
const SIT_BODY_PATH =
  "M 206 500 "
  + "C 202 544, 196 574, 174 612 "
  + "C 162 634, 174 662, 206 670 "
  + "C 234 676, 256 664, 264 654 "
  + "C 254 688, 264 720, 304 724 "
  + "C 338 728, 356 710, 368 690 "
  + "C 432 688, 492 658, 516 606 "
  + "C 536 562, 526 512, 482 486 "
  + "C 412 466, 260 472, 206 500 Z";

// Walking torso (cute chubby leaning cat body for quadruped walk cycle)
const WALK_BODY_PATH =
  "M 232 508 "
  + "C 242 468, 348 452, 456 470 "
  + "C 534 484, 578 524, 574 584 "
  + "C 570 644, 510 678, 412 678 "
  + "C 314 678, 240 650, 224 596 "
  + "C 216 568, 222 536, 232 508 Z";

function matchRequired(text, regex, label) {
  const m = text.match(regex);
  if (!m) throw new Error(`Missing ${label} in chibi-base.svg`);
  return m[1];
}

function sinWave(t) {
  return Math.sin(t * Math.PI * 2);
}

function blinkEnvelope(t, center, width = 0.08) {
  const d = Math.abs(t - center);
  if (d >= width) return 0;
  return Math.cos((d / width) * Math.PI * 0.5) ** 2;
}

/** Build a smooth thick rounded stroke path for the articulated tail. */
function buildTailPath(mode, wag = 0, lift = 0) {
  if (mode === "walk") {
    // Expressive tall S-curved cat tail held cheerfully upright behind walking Chibi!
    const sway = wag * 46;
    const tipX = 636 + sway;
    const tipY = 304 - lift * 24 + Math.abs(wag) * 16;
    return `M 548 536 C 630 518, ${664 + sway * 0.45} 430, ${622 + sway * 0.7} 374 C ${598 + sway * 0.85} 342, ${608 + sway * 0.9} 316, ${tipX.toFixed(1)} ${tipY.toFixed(1)}`;
  }
  if (mode === "alert") {
    // Poised upright-curved tail for listening with a subtle tip twitch
    const twitch = wag * 28;
    return `M 508 552 C 622 556, 658 640, 622 710 C 594 764, ${508 + twitch * 0.4} 780, ${(420 + twitch).toFixed(1)} ${(768 - Math.abs(wag) * 18).toFixed(1)}`;
  }
  if (mode === "up") {
    // Lively happy tail curved high for speaking / celebrating / greeting
    const sway = wag * 40;
    return `M 506 544 C 618 536, ${666 + sway * 0.3} 472, ${646 + sway * 0.65} 404 C ${634 + sway * 0.85} 364, ${616 + sway} 346, ${(596 + sway).toFixed(1)} ${(338 - lift * 14).toFixed(1)}`;
  }
  if (mode === "sleep") {
    // Cozy tucked tail wrapped tightly around paws
    const breathe = wag * 6;
    return `M 498 564 C 588 584, 616 668, 566 728 C 516 774, 396 782, ${(330 + breathe).toFixed(1)} ${(756 - breathe * 0.5).toFixed(1)}`;
  }
  if (mode === "held") {
    // Dangling swinging tail below body
    const sway = wag * 52;
    return `M 492 590 C ${550 + sway * 0.3} 650, ${558 + sway * 0.6} 730, ${(496 + sway).toFixed(1)} 792`;
  }
  // Default signature Chibi curled tail sweeping right and curving under bottom-left (with real smooth tip wag!)
  const tipDx = wag * 26;
  const tipDy = -wag * 18;
  const midDx = wag * 14;
  return `M 506 550 C 618 556, ${654 + midDx * 0.6} 646, ${612 + midDx} 716 C 574 776, 464 786, ${(364 + tipDx).toFixed(1)} ${(772 + tipDy).toFixed(1)}`;
}

/** Build a cute rounded leg/paw capsule path from hip (x1,y1) to paw tip (x2,y2). */
function pawLine(x1, y1, x2, y2) {
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

/** Build all silhouette primitives (drawn twice: first white border pass, then black fill pass = zero seams!). */
function renderSilhouetteParts(p, isBorderPass) {
  const fill = isBorderPass ? "#FFFFFF" : "#0D0D0F";
  const stroke = isBorderPass ? "#FFFFFF" : "#0D0D0F";
  const outlineW = isBorderPass ? BORDER_STROKE * 2 : 0;
  const tailW = (p.tailWidth ?? 78) + outlineW;
  const pawW = (p.pawWidth ?? 64) + outlineW;

  const headTx = `translate(${(310 + p.headTx).toFixed(1)} ${(450 + p.headTy).toFixed(1)}) rotate(${p.headRot.toFixed(2)}) translate(-310 -450)`;
  const leftEarTx = `translate(270 190) rotate(${p.leftEarRot.toFixed(2)}) translate(-270 -190)`;
  const rightEarTx = `translate(495 290) rotate(${p.rightEarRot.toFixed(2)}) translate(-495 -290)`;

  const tailPath = buildTailPath(p.tailMode, p.tailWag, p.tailLift);
  const parts = [];

  // 1. Tail (behind body)
  parts.push(`<path d="${tailPath}" fill="none" stroke="${stroke}" stroke-width="${tailW}" stroke-linecap="round" stroke-linejoin="round"/>`);

  // 2. Body + Legs
  if (p.pose === "walk") {
    // 4-legged animated chibi cat walk cycle!
    // Back-left & front-left (far side), torso, then back-right & front-right (near side)
    const stride = p.walkPhase * Math.PI * 2;
    const leg = (hipX, hipY, phase, reachX = 56, liftY = 36, lenY = 126) => {
      const s = Math.sin(stride + phase);
      const c = Math.cos(stride + phase);
      const footX = hipX + s * reachX;
      const footY = hipY + lenY - Math.max(0, c) * liftY;
      return `<path d="${pawLine(hipX, hipY, footX, footY)}" fill="none" stroke="${stroke}" stroke-width="${pawW}" stroke-linecap="round"/>`;
    };
    const bodyTx = `translate(400 580) rotate(${p.bodyRot.toFixed(2)}) translate(-400 -580)`;
    parts.push(`<g transform="${bodyTx}">`);
    // Far legs
    parts.push(leg(310, 628, Math.PI, 58, 38, 126)); // front-far
    parts.push(leg(504, 622, 0, 56, 36, 128));       // back-far
    // Torso
    parts.push(`<path d="${WALK_BODY_PATH}" fill="${fill}"${isBorderPass ? ` stroke="${stroke}" stroke-width="${outlineW}" stroke-linejoin="round"` : ""}/>`);
    // Near legs
    parts.push(leg(276, 632, 0, 58, 38, 126));       // front-near
    parts.push(leg(470, 628, Math.PI, 56, 36, 128)); // back-near
    parts.push(`</g>`);
  } else if (p.pose === "held") {
    // Dangling kicking little paws while held!
    const kick = Math.sin(p.walkPhase * Math.PI * 2) * 34;
    const bodyTx = `translate(360 560) rotate(${p.bodyRot.toFixed(2)}) translate(-360 -560)`;
    parts.push(`<g transform="${bodyTx}">`);
    parts.push(`<path d="${SIT_BODY_PATH}" fill="${fill}"${isBorderPass ? ` stroke="${stroke}" stroke-width="${outlineW}" stroke-linejoin="round"` : ""}/>`);
    parts.push(`<path d="${pawLine(246, 634, 212 + kick, 744)}" fill="none" stroke="${stroke}" stroke-width="${pawW * 0.92}" stroke-linecap="round"/>`);
    parts.push(`<path d="${pawLine(334, 650, 344 - kick, 758)}" fill="none" stroke="${stroke}" stroke-width="${pawW * 0.92}" stroke-linecap="round"/>`);
    parts.push(`</g>`);
  } else {
    // Sitting body (faithful Chibi silhouette)
    const bodyTx = `translate(360 640) rotate(${p.bodyRot.toFixed(2)}) translate(-360 -640)`;
    parts.push(`<g transform="${bodyTx}">`);
    parts.push(`<path d="${SIT_BODY_PATH}" fill="${fill}"${isBorderPass ? ` stroke="${stroke}" stroke-width="${outlineW}" stroke-linejoin="round"` : ""}/>`);
    parts.push(`</g>`);
  }

  // 3. Articulated Head + Ears
  parts.push(`<g transform="${headTx}">`);
  parts.push(`<path d="${LEFT_EAR_PATH}" fill="${fill}"${isBorderPass ? ` stroke="${stroke}" stroke-width="${outlineW}" stroke-linejoin="round"` : ""} transform="${leftEarTx}"/>`);
  parts.push(`<path d="${RIGHT_EAR_PATH}" fill="${fill}"${isBorderPass ? ` stroke="${stroke}" stroke-width="${outlineW}" stroke-linejoin="round"` : ""} transform="${rightEarTx}"/>`);
  parts.push(`<path d="${HEAD_CORE_PATH}" fill="${fill}"${isBorderPass ? ` stroke="${stroke}" stroke-width="${outlineW}" stroke-linejoin="round"` : ""}/>`);
  parts.push(`</g>`);

  // 4. Optional expressive gesture paw (raised to chin when thinking, waving when greeting, paws up when celebrating!)
  if (p.gesturePaw === "think") {
    const tap = p.gesturePhase * 12;
    const pawD = `M 206 588 Q 146 538, ${(174 + tap * 0.4).toFixed(1)} ${(484 - tap).toFixed(1)}`;
    parts.push(`<path d="${pawD}" fill="none" stroke="${stroke}" stroke-width="${58 + outlineW}" stroke-linecap="round"/>`);
  } else if (p.gesturePaw === "wave") {
    const wave = p.gesturePhase * 34;
    const pawD = `M 192 558 Q 112 496, ${(96 + wave).toFixed(1)} ${(408 - Math.abs(wave) * 0.35).toFixed(1)}`;
    parts.push(`<path d="${pawD}" fill="none" stroke="${stroke}" stroke-width="${56 + outlineW}" stroke-linecap="round"/>`);
  } else if (p.gesturePaw === "celebrate") {
    const lift = p.gesturePhase * 24;
    parts.push(`<path d="M 192 556 Q 116 490, 102 ${(418 - lift).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${54 + outlineW}" stroke-linecap="round"/>`);
    parts.push(`<path d="M 464 556 Q 534 494, 548 ${(426 - lift).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${54 + outlineW}" stroke-linecap="round"/>`);
  }

  return parts.join("\n");
}

function renderFaceDetails(p) {
  const headTx = `translate(${(310 + p.headTx).toFixed(1)} ${(450 + p.headTy).toFixed(1)}) rotate(${p.headRot.toFixed(2)}) translate(-310 -450)`;
  const rightEarTx = `translate(495 290) rotate(${p.rightEarRot.toFixed(2)}) translate(-495 -290)`;

  let eyesMarkup = "";
  if (p.eyeMode === "happy") {
    eyesMarkup = `<g fill="none" stroke="#FFFFFF" stroke-width="26" stroke-linecap="round" stroke-linejoin="round">
      <path d="M 118 358 Q 174 280 232 358"/>
      <path d="M 294 414 Q 370 326 450 414"/>
    </g>`;
  } else if (p.eyeMode === "sleep") {
    eyesMarkup = `<g fill="none" stroke="#FFFFFF" stroke-width="22" stroke-linecap="round" stroke-linejoin="round">
      <path d="M 118 340 Q 174 402 232 346"/>
      <path d="M 296 394 Q 370 462 448 400"/>
    </g>`;
  } else if (p.eyeMode === "error") {
    eyesMarkup = `<g fill="none" stroke="#FFFFFF" stroke-width="26" stroke-linecap="round">
      <path d="M 124 290 L 224 398 M 224 290 L 124 398"/>
      <path d="M 312 342 L 430 456 M 430 342 L 312 456"/>
    </g>`;
  } else {
    const openY = Math.max(0.06, 1 - p.blink);
    const leftScaleTx = openY < 0.999
      ? `translate(${LEFT_EYE.cx} ${LEFT_EYE.cy}) scale(1 ${openY.toFixed(3)}) translate(${-LEFT_EYE.cx} ${-LEFT_EYE.cy})`
      : "";
    const rightScaleTx = openY < 0.999
      ? `translate(${RIGHT_EYE.cx} ${RIGHT_EYE.cy}) scale(1 ${openY.toFixed(3)}) translate(${-RIGHT_EYE.cx} ${-RIGHT_EYE.cy})`
      : "";

    const leftPupilTx = `translate(${(LEFT_EYE.cx + p.pupilDx).toFixed(1)} ${(LEFT_EYE.cy + p.pupilDy).toFixed(1)}) scale(${p.pupilScale}) translate(${-LEFT_EYE.cx} ${-LEFT_EYE.cy})`;
    const rightPupilTx = `translate(${(RIGHT_EYE.cx + p.pupilDx).toFixed(1)} ${(RIGHT_EYE.cy + p.pupilDy).toFixed(1)}) scale(${p.pupilScale}) translate(${-RIGHT_EYE.cx} ${-RIGHT_EYE.cy})`;

    let lidOverlay = "";
    if (p.eyeMode === "focused") {
      lidOverlay = `<g clip-path="url(#head-clip)" fill="#0D0D0F">
        <rect x="70" y="190" width="210" height="104" transform="rotate(8 ${LEFT_EYE.cx} ${LEFT_EYE.cy})"/>
        <rect x="250" y="246" width="245" height="104" transform="rotate(-6 ${RIGHT_EYE.cx} ${RIGHT_EYE.cy})"/>
      </g>`;
    } else if (p.eyeMode === "thinking") {
      // Subtle asymmetric pondering squint on the right eye for unmistakable thinking character!
      lidOverlay = `<g clip-path="url(#head-clip)" fill="#0D0D0F">
        <rect x="260" y="250" width="235" height="72" transform="rotate(-8 ${RIGHT_EYE.cx} ${RIGHT_EYE.cy})"/>
      </g>`;
    }

    eyesMarkup = `<g>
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

  // Animated cute minimalist white cat mouth (bold & readable for speaking & eating!)
  let mouthMarkup = "";
  if (p.mouthOpen > 0.08) {
    const ry = 14 + p.mouthOpen * 30;
    const rx = 20 + p.mouthOpen * 16;
    mouthMarkup = `<g transform="translate(244 494) rotate(8)">
      <ellipse cx="0" cy="0" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="#FFFFFF"/>
      <ellipse cx="0" cy="${(ry * 0.14).toFixed(1)}" rx="${(rx * 0.56).toFixed(1)}" ry="${(ry * 0.52).toFixed(1)}" fill="#0D0D0F"/>
    </g>`;
  } else if (p.mouthMode === "smile") {
    mouthMarkup = `<path d="M 220 490 Q 234 510 246 492 Q 258 510 274 492" fill="none" stroke="#FFFFFF" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>`;
  }

  // Subtle white outline on thinking paw cuff so the lifted paw reads clearly against the black cheek!
  let pawHighlight = "";
  if (p.gesturePaw === "think") {
    const tap = p.gesturePhase * 12;
    const cx = 176 + tap * 0.4;
    const cy = 486 - tap;
    pawHighlight = `<g>
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="29" fill="#0D0D0F" stroke="#FFFFFF" stroke-width="8"/>
    </g>`;
  }

  return `<g transform="${headTx}">
    <path d="${innerEarPath}" fill="#FFFFFF" transform="${rightEarTx}"/>
    ${eyesMarkup}
    ${mouthMarkup}
  </g>
  ${pawHighlight}`;
}

function buildFrameSvg(rawParams = {}) {
  const p = {
    pose: "sit",
    tx: 0,
    ty: 0,
    scaleX: 1,
    scaleY: 1,
    rotate: 0,
    pivotY: FOOT_Y,
    flipX: false,
    headTx: 0,
    headTy: 0,
    headRot: 0,
    bodyRot: 0,
    leftEarRot: 0,
    rightEarRot: 0,
    tailMode: "sit",
    tailWag: 0,
    tailLift: 0,
    tailWidth: 76,
    pawWidth: 64,
    walkPhase: 0,
    gesturePaw: null,
    gesturePhase: 0,
    eyeMode: "normal",
    blink: 0,
    pupilDx: 0,
    pupilDy: 0,
    pupilScale: 1,
    mouthOpen: 0,
    mouthMode: null,
    ...rawParams,
  };

  const fx = p.flipX ? -1 : 1;
  const animTransform = [
    `translate(${(FOOT_X + p.tx).toFixed(2)} ${(p.pivotY + p.ty).toFixed(2)})`,
    `rotate(${p.rotate.toFixed(2)})`,
    `scale(${(fx * p.scaleX).toFixed(4)} ${p.scaleY.toFixed(4)})`,
    `translate(0 ${(FOOT_Y - p.pivotY).toFixed(2)})`,
    `scale(${BASE_SCALE})`,
    `translate(${-SRC_CX} ${-SRC_FOOT_Y})`,
  ].join(" ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">
  <defs>
    <clipPath id="head-clip"><path d="${HEAD_CORE_PATH}"/></clipPath>
  </defs>
  <g transform="${animTransform}">
    <!-- Pass 1: Continuous thin crisp white outer border around the entire articulated silhouette -->
    <g id="outline-pass">
      ${renderSilhouetteParts(p, true)}
    </g>
    <!-- Pass 2: Unified solid black silhouette (zero internal seams) -->
    <g id="fill-pass">
      ${renderSilhouetteParts(p, false)}
    </g>
    <!-- Pass 3: White inner ear, expressive eyes, mouth & gesture highlights -->
    <g id="details-pass">
      ${renderFaceDetails(p)}
    </g>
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

function renderBedBackSvg(opacity = 1) {
  const ow = BORDER_STROKE * 2;
  const bedOuter = "M 64 662 C 64 560, 198 518, 376 518 C 554 518, 688 560, 688 662 C 688 766, 560 812, 376 812 C 192 812, 64 766, 64 662 Z";
  const bedInner = "M 118 656 C 118 594, 226 562, 376 562 C 526 562, 634 594, 634 656 C 634 716, 526 746, 376 746 C 226 746, 118 716, 118 656 Z";
  return `<g opacity="${opacity.toFixed(3)}">
    <path d="${bedOuter}" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="${ow}" stroke-linejoin="round"/>
    <path d="${bedOuter}" fill="#17191F"/>
    <path d="${bedInner}" fill="#262A35" stroke="#FFFFFF" stroke-width="7" stroke-opacity="0.72"/>
  </g>`;
}

function renderBedFrontRimSvg(opacity = 1) {
  return `<g opacity="${opacity.toFixed(3)}">
    <path d="M 74 680 C 96 766, 214 812, 376 812 C 538 812, 656 766, 678 680 C 640 734, 526 762, 376 762 C 226 762, 112 734, 74 680 Z" fill="#17191F"/>
    <path d="M 74 680 C 112 734, 226 762, 376 762 C 526 762, 640 734, 678 680" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round" stroke-opacity="0.82"/>
    <path d="M 70 676 C 90 768, 212 812, 376 812 C 540 812, 662 768, 682 676" fill="none" stroke="#FFFFFF" stroke-width="11.5" stroke-linecap="round"/>
  </g>`;
}

function renderCurledSleepFrameSvg(breathe = 0, curlProgress = 1, bedOpacity = 1) {
  const sleepScale = 0.80;
  const ow = BORDER_STROKE * 2;
  const tx = [
    `translate(${FOOT_X.toFixed(2)} ${FOOT_Y.toFixed(2)})`,
    `scale(${(BASE_SCALE * sleepScale).toFixed(4)})`,
    `translate(${-SRC_CX} ${-SRC_FOOT_Y})`,
  ].join(" ");

  const bodyScaleX = 1 + breathe * 0.024;
  const bodyScaleY = 1 - breathe * 0.022;
  const bodyTx = `translate(392 666) scale(${bodyScaleX.toFixed(4)} ${bodyScaleY.toFixed(4)}) translate(-392 -666)`;
  const headY = 572 + (1 - curlProgress) * -28 + breathe * 5;
  const headRot = -13 + (1 - curlProgress) * 6 + breathe * 1.4;
  const headTx = `translate(285 ${headY.toFixed(1)}) rotate(${headRot.toFixed(2)}) scale(0.79) translate(-310 -450)`;

  const curledBody = "M 192 618 C 216 526, 366 490, 496 520 C 578 540, 616 604, 594 670 C 570 726, 468 748, 356 744 C 244 740, 174 696, 192 618 Z";
  const tailTipX = 294 + breathe * 8;
  const tailTipY = 726 - breathe * 4;
  const sleepTail = `M 564 636 C 618 672, 574 734, 474 746 C 392 754, 326 744, ${tailTipX.toFixed(1)} ${tailTipY.toFixed(1)}`;
  const frontPaw = "M 186 672 C 154 676, 146 710, 178 724 C 206 736, 240 722, 246 700 Z";

  const catSil = (isBorder) => {
    const f = isBorder ? "#FFFFFF" : "#0D0D0F";
    const s = isBorder ? "#FFFFFF" : "#0D0D0F";
    const w = isBorder ? ow * 0.88 : 0;
    return [
      `<g transform="${bodyTx}">`,
      `  <path d="${curledBody}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `  <path d="${sleepTail}" fill="none" stroke="${s}" stroke-width="${62 + w}" stroke-linecap="round"/>`,
      `  <path d="${frontPaw}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `</g>`,
      `<g transform="${headTx}">`,
      `  <path d="${LEFT_EAR_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""} transform="translate(270 190) rotate(${(-10 + breathe * 1.6).toFixed(2)}) translate(-270 -190)"/>`,
      `  <path d="${RIGHT_EAR_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""} transform="translate(495 290) rotate(${(8 - breathe * 1.4).toFixed(2)}) translate(-495 -290)"/>`,
      `  <path d="${HEAD_CORE_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `</g>`,
    ].join("");
  };

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">
  <g transform="${tx}">
    ${renderBedBackSvg(bedOpacity)}
    ${catSil(true)}
    ${catSil(false)}
    <g transform="${headTx}">
      <path d="${innerEarPath}" fill="#FFFFFF" transform="translate(495 290) rotate(${(8 - breathe * 1.4).toFixed(2)}) translate(-495 -290)"/>
      <g fill="none" stroke="#FFFFFF" stroke-width="24" stroke-linecap="round" stroke-linejoin="round">
        <path d="M 118 344 Q 174 406 232 350"/>
        <path d="M 296 398 Q 370 464 448 404"/>
      </g>
    </g>
    ${renderBedFrontRimSvg(bedOpacity)}
  </g>
</svg>`;
}

/** Walking toward the cushion + curling into bed (intro clip for resting). */
function renderRestingEnterFrameSvg(t) {
  if (t >= 0.72) {
    const p = (t - 0.72) / 0.28;
    const smooth = p * p * (3 - 2 * p);
    return renderCurledSleepFrameSvg(0, smooth, 1);
  }
  const walkT = t / 0.72;
  const smoothWalk = walkT * walkT * (3 - 2 * walkT);
  const bedAppear = Math.min(1, t / 0.22);
  const ow = BORDER_STROKE * 2;
  const bedScale = 0.62 + smoothWalk * 0.18;
  const bedX = FOOT_X - (1 - smoothWalk) * 58;
  const bedTx = `translate(${bedX.toFixed(1)} ${FOOT_Y.toFixed(1)}) scale(${(BASE_SCALE * bedScale).toFixed(4)}) translate(${-SRC_CX} ${-SRC_FOOT_Y})`;

  const catScale = 0.96 - smoothWalk * 0.14;
  const catX = FOOT_X + (1 - smoothWalk) * 56;
  const catBob = Math.abs(Math.sin(walkT * Math.PI * 3)) * 8;
  const catTx = `translate(${catX.toFixed(1)} ${(FOOT_Y - catBob).toFixed(1)}) scale(${(BASE_SCALE * catScale).toFixed(4)}) translate(${-SRC_CX} ${-SRC_FOOT_Y})`;

  const stride = walkT * Math.PI * 4;
  const leg = (hipX, hipY, phase, stroke, w) => {
    const s = Math.sin(stride + phase);
    const c = Math.cos(stride + phase);
    const fx = hipX + s * 48;
    const fy = hipY + 122 - Math.max(0, c) * 32;
    return `<path d="${pawLine(hipX, hipY, fx, fy)}" fill="none" stroke="${stroke}" stroke-width="${60 + w}" stroke-linecap="round"/>`;
  };
  const tailSway = Math.sin(walkT * Math.PI * 2) * 26;
  const tailPath = `M 548 536 C 626 520, ${(652 + tailSway * 0.4).toFixed(1)} 434, ${(616 + tailSway * 0.7).toFixed(1)} 378 C 594 344, 604 322, ${(626 + tailSway).toFixed(1)} 312`;
  const headY = 468 + smoothWalk * 24;
  const headRot = -4 - smoothWalk * 6;
  const headTx = `translate(278 ${headY.toFixed(1)}) rotate(${headRot.toFixed(2)}) translate(-310 -450)`;

  const catSil = (isBorder) => {
    const f = isBorder ? "#FFFFFF" : "#0D0D0F";
    const s = isBorder ? "#FFFFFF" : "#0D0D0F";
    const w = isBorder ? ow : 0;
    return [
      `<path d="${tailPath}" fill="none" stroke="${s}" stroke-width="${72 + w}" stroke-linecap="round"/>`,
      leg(310, 628, Math.PI, s, w),
      leg(504, 622, 0, s, w),
      `<path d="${WALK_BODY_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      leg(276, 632, 0, s, w),
      leg(470, 628, Math.PI, s, w),
      `<g transform="${headTx}">`,
      `  <path d="${LEFT_EAR_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `  <path d="${RIGHT_EAR_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `  <path d="${HEAD_CORE_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `</g>`,
    ].join("");
  };

  // Eyes progressively get sleepier (1.0 -> 0.25) as Chibi reaches the bed
  const eyeOpenY = Math.max(0.22, 0.78 - smoothWalk * 0.52);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">
  <g transform="${bedTx}">
    ${renderBedBackSvg(bedAppear)}
    ${renderBedFrontRimSvg(bedAppear)}
  </g>
  <g transform="${catTx}">
    ${catSil(true)}
    ${catSil(false)}
    <g transform="${headTx}">
      <path d="${innerEarPath}" fill="#FFFFFF"/>
      <g transform="translate(${LEFT_EYE.cx} ${LEFT_EYE.cy}) scale(1 ${eyeOpenY.toFixed(3)}) translate(${-LEFT_EYE.cx} ${-LEFT_EYE.cy})">
        <path d="${leftEyeOuter}" fill="#FFFFFF"/><path d="${leftPupil}" fill="#0D0D0F"/>
      </g>
      <g transform="translate(${RIGHT_EYE.cx} ${RIGHT_EYE.cy}) scale(1 ${eyeOpenY.toFixed(3)}) translate(${-RIGHT_EYE.cx} ${-RIGHT_EYE.cy})">
        <path d="${rightEyeOuter}" fill="#FFFFFF"/><path d="${rightPupil}" fill="#0D0D0F"/>
      </g>
    </g>
  </g>
</svg>`;
}

/**
 * Wake-up outro clip: dramatic high arched-back cat stretch (no mouth!)
 * transitioning smoothly from the fading cushion back into sitting Chibi at 100%.
 */
function renderRestingExitFrameSvg(t) {
  // Final 24% transitions back into sitting Chibi opening eyes cleanly
  if (t >= 0.78) {
    const p = (t - 0.78) / 0.22;
    const smooth = p * p * (3 - 2 * p);
    return buildFrameSvg({
      scaleX: 0.92 + smooth * 0.08,
      scaleY: 0.94 + smooth * 0.06,
      headTy: (1 - smooth) * 8,
      headRot: (1 - smooth) * -4,
      tailMode: smooth < 0.5 ? "up" : "sit",
      tailWag: (1 - smooth) * 0.4,
      blink: Math.max(0, 1 - smooth * 1.4),
    });
  }

  // Dramatic arch envelope peaks cleanly around t = 0.44
  const archPhase = t / 0.78;
  const arch = Math.sin(archPhase * Math.PI); // 0 -> 1 -> 0
  const archBoost = Math.pow(arch, 0.75);
  const bedOpacity = Math.max(0, 0.85 * (1 - archPhase * 1.15));
  const scale = 0.82 + archPhase * 0.16;

  const tx = `translate(${FOOT_X.toFixed(2)} ${FOOT_Y.toFixed(2)}) scale(${(BASE_SCALE * scale).toFixed(4)}) translate(${-SRC_CX} ${-SRC_FOOT_Y})`;
  const ow = BORDER_STROKE * 2;

  // Extra-high smooth arched cat back! Spine domes way up into a silky rainbow hump while legs stay solidly fused into the torso.
  const domeTopY = 472 - archBoost * 194;   // peaks at y=278 (dramatic silky cat arch!)
  const bellyY = 654 - archBoost * 114;     // tucked belly arch underneath (peaks at y=540)
  const frontShoulderY = 592 + archBoost * 16;
  const hipY = 552 - archBoost * 48;
  const archedBody =
    `M 222 ${frontShoulderY.toFixed(1)} `
    + `C 256 ${(domeTopY + 52).toFixed(1)}, 344 ${domeTopY.toFixed(1)}, 426 ${domeTopY.toFixed(1)} `
    + `C 514 ${domeTopY.toFixed(1)}, 574 ${(hipY - 8).toFixed(1)}, 566 ${(hipY + 86).toFixed(1)} `
    + `C 534 ${(bellyY + 34).toFixed(1)}, 470 ${bellyY.toFixed(1)}, 404 ${bellyY.toFixed(1)} `
    + `C 336 ${bellyY.toFixed(1)}, 270 ${(bellyY + 36).toFixed(1)}, 222 ${frontShoulderY.toFixed(1)} Z`;

  // Tall proud curved tail rising high behind the arch
  const tailLift = archBoost * 62;
  const tailWag = Math.sin(archPhase * Math.PI * 2) * 18;
  const tailPath =
    `M 540 ${(hipY + 10).toFixed(1)} `
    + `C 630 ${(hipY - 58 - tailLift * 0.4).toFixed(1)}, ${(654 + tailWag * 0.4).toFixed(1)} ${(286 - tailLift * 0.7).toFixed(1)}, ${(602 + tailWag).toFixed(1)} ${(210 - tailLift).toFixed(1)} `
    + `C ${(578 + tailWag).toFixed(1)} ${(182 - tailLift).toFixed(1)}, ${(552 + tailWag).toFixed(1)} ${(178 - tailLift).toFixed(1)}, ${(536 + tailWag).toFixed(1)} ${(190 - tailLift).toFixed(1)}`;

  // Head dipped slightly forward-down during peak stretch (classic cat arch posture!)
  const headX = 216 - archBoost * 14;
  const headY = 528 + archBoost * 22;
  const headRot = -8 - archBoost * 8;
  const headTx = `translate(${headX.toFixed(1)} ${headY.toFixed(1)}) rotate(${headRot.toFixed(2)}) scale(0.85) translate(-310 -450)`;

  // Legs anchored deep inside shoulder & hip mass so the silhouette never splits at peak arch
  const frontLegTopY1 = frontShoulderY - 22;
  const frontLegTopY2 = Math.min(frontShoulderY - 14, bellyY - 24);
  const backLegTopY1 = hipY + 4;
  const backLegTopY2 = Math.min(hipY + 14, bellyY - 22);
  const frontPawX1 = 236 - archBoost * 24;
  const frontPawX2 = 288 - archBoost * 18;
  const backPawX1 = 546 + archBoost * 12;
  const backPawX2 = 486 + archBoost * 8;

  const sil = (isBorder) => {
    const f = isBorder ? "#FFFFFF" : "#0D0D0F";
    const s = isBorder ? "#FFFFFF" : "#0D0D0F";
    const w = isBorder ? ow : 0;
    return [
      `<path d="${tailPath}" fill="none" stroke="${s}" stroke-width="${66 + w}" stroke-linecap="round"/>`,
      `<path d="${pawLine(530, backLegTopY1, backPawX1, 792)}" fill="none" stroke="${s}" stroke-width="${58 + w}" stroke-linecap="round"/>`,
      `<path d="${pawLine(482, backLegTopY2, backPawX2, 798)}" fill="none" stroke="${s}" stroke-width="${58 + w}" stroke-linecap="round"/>`,
      `<path d="${pawLine(252, frontLegTopY1, frontPawX1, 792)}" fill="none" stroke="${s}" stroke-width="${58 + w}" stroke-linecap="round"/>`,
      `<path d="${pawLine(298, frontLegTopY2, frontPawX2, 798)}" fill="none" stroke="${s}" stroke-width="${58 + w}" stroke-linecap="round"/>`,
      `<path d="${archedBody}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `<g transform="${headTx}">`,
      `  <path d="${LEFT_EAR_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""} transform="translate(270 190) rotate(${(-6 - archBoost * 6).toFixed(2)}) translate(-270 -190)"/>`,
      `  <path d="${RIGHT_EAR_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""} transform="translate(495 290) rotate(${(6 + archBoost * 6).toFixed(2)}) translate(-495 -290)"/>`,
      `  <path d="${HEAD_CORE_PATH}" fill="${f}"${isBorder ? ` stroke="${s}" stroke-width="${w}" stroke-linejoin="round"` : ""}/>`,
      `</g>`,
    ].join("");
  };

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">
  <g transform="${tx}">
    ${bedOpacity > 0.02 ? `<g opacity="${bedOpacity.toFixed(3)}"><ellipse cx="386" cy="788" rx="224" ry="38" fill="#17191F" stroke="#FFFFFF" stroke-width="10"/></g>` : ""}
    ${sil(true)}
    ${sil(false)}
    <g transform="${headTx}">
      <path d="${innerEarPath}" fill="#FFFFFF" transform="translate(495 290) rotate(${(6 + archBoost * 6).toFixed(2)}) translate(-495 -290)"/>
      <!-- Cozy squinted stretch eyes, NO mouth -->
      <g fill="none" stroke="#FFFFFF" stroke-width="24" stroke-linecap="round" stroke-linejoin="round">
        <path d="M 118 358 Q 174 294 232 358"/>
        <path d="M 294 414 Q 370 340 450 414"/>
      </g>
    </g>
  </g>
</svg>`;
}

function generateClipFrames(spec) {
  const frames = [];
  for (let i = 0; i < spec.frames; i++) {
    const t = i / spec.frames;
    frames.push(spec.svg ? spec.svg(t, i) : buildFrameSvg(spec.frame(t, i)));
  }
  return frames;
}

const clipSpecs = {
  idle: {
    frames: 36,
    delayMs: 52,
    frame: (t) => {
      const breathe = sinWave(t);
      const blink = blinkEnvelope(t, 0.72, 0.075);
      return {
        scaleX: 1 - breathe * 0.012,
        scaleY: 1 + breathe * 0.018,
        headTy: -breathe * 5,
        headRot: breathe * 1.4,
        rightEarRot: Math.sin(t * Math.PI * 2 + 0.8) * 2.2,
        tailWag: sinWave(t),
        blink,
        pupilDx: sinWave(t) * 4,
      };
    },
  },
  "idle-curious": {
    frames: 36,
    delayMs: 52,
    frame: (t) => {
      const sway = sinWave(t);
      const earTwitch = Math.max(0, Math.sin(t * Math.PI * 6)) * (t > 0.25 && t < 0.6 ? 1 : 0);
      const blink = Math.max(blinkEnvelope(t, 0.22, 0.06), blinkEnvelope(t, 0.38, 0.06));
      return {
        headRot: sway * 6.5,
        headTy: -Math.abs(sway) * 6,
        leftEarRot: -earTwitch * 8,
        rightEarRot: earTwitch * 9,
        tailWag: Math.sin(t * Math.PI * 4) * 0.85,
        blink,
        pupilDx: sway * 14,
        pupilDy: -Math.abs(sway) * 5,
      };
    },
  },
  "walk-left": {
    frames: 24,
    delayMs: 36,
    frame: (t) => {
      // Real 4-paw chibi cat walking cycle with stride bob, forward head bob & upright swishing tail!
      const bob = Math.abs(Math.sin(t * Math.PI * 2));
      const strideSway = sinWave(t);
      return {
        pose: "walk",
        walkPhase: t,
        ty: -bob * 12,
        bodyRot: -3.5 + strideSway * 2.4,
        headTx: -22,
        headTy: 10 - bob * 10,
        headRot: -5 + Math.sin((t - 0.12) * Math.PI * 2) * 3.8,
        leftEarRot: -bob * 5,
        rightEarRot: bob * 4,
        tailMode: "walk",
        tailWag: sinWave(t),
        tailLift: bob * 0.5,
        pupilDx: -12,
        pupilDy: 2,
      };
    },
  },
  "walk-right": {
    frames: 24,
    delayMs: 36,
    frame: (t) => {
      const bob = Math.abs(Math.sin(t * Math.PI * 2));
      const strideSway = sinWave(t);
      return {
        pose: "walk",
        flipX: true,
        walkPhase: t,
        ty: -bob * 12,
        bodyRot: -3.5 + strideSway * 2.4,
        headTx: -22,
        headTy: 10 - bob * 10,
        headRot: -5 + Math.sin((t - 0.12) * Math.PI * 2) * 3.8,
        leftEarRot: -bob * 5,
        rightEarRot: bob * 4,
        tailMode: "walk",
        tailWag: sinWave(t),
        tailLift: bob * 0.5,
        pupilDx: -12,
        pupilDy: 2,
      };
    },
  },
  listening: {
    frames: 32,
    delayMs: 48,
    frame: (t) => {
      // Unmistakable ATTENTIVE LISTENING: leaning forward, curious tilted head, active ear perks & wide alert eyes!
      const breathe = sinWave(t);
      const perk = blinkEnvelope(t, 0.28, 0.12) + blinkEnvelope(t, 0.52, 0.1) * 0.75;
      const blink = blinkEnvelope(t, 0.85, 0.06);
      return {
        bodyRot: -3,
        headTx: -14,
        headTy: -10 - breathe * 4,
        headRot: -9.5 + breathe * 2,
        leftEarRot: -4 - perk * 10,
        rightEarRot: -2 - perk * 9,
        tailMode: "alert",
        tailWag: blinkEnvelope(t, 0.65, 0.18) * 1.1,
        blink,
        pupilDx: -4,
        pupilDy: -8,
        pupilScale: 1.09,
      };
    },
  },
  processing: {
    frames: 36,
    delayMs: 52,
    frame: (t) => {
      // Unmistakable THINKING: tilted head back-right, cute paw tapping chin/cheek, eyes scanning upward, slow tail!
      const wave = sinWave(t);
      const tap = Math.sin(t * Math.PI * 4) * 0.5 + 0.5;
      const blink = blinkEnvelope(t, 0.62, 0.07);
      return {
        eyeMode: "thinking",
        bodyRot: 3,
        headTx: 12,
        headTy: -6 + wave * 4,
        headRot: 11 + wave * 2.5,
        leftEarRot: 5 + wave * 2,
        rightEarRot: -4 - wave * 2,
        gesturePaw: "think",
        gesturePhase: tap,
        tailMode: "sit",
        tailWag: wave * 0.65,
        blink,
        pupilDx: sinWave(t) * 18,
        pupilDy: -22,
      };
    },
  },
  speaking: {
    frames: 24,
    delayMs: 42,
    frame: (t) => {
      // Unmistakable TALKING: lively open/closing white mouth in natural syllable cadence + expressive head nods + raised happy tail!
      const raw = Math.sin(t * Math.PI * 4) * 0.6 + Math.sin(t * Math.PI * 6 + 0.6) * 0.4;
      const speech = Math.max(0, Math.min(1, raw * 0.85 + 0.35));
      const nod = Math.sin(t * Math.PI * 4);
      return {
        headTy: -speech * 14,
        headRot: -2 + nod * 5.8,
        leftEarRot: -speech * 5,
        rightEarRot: -speech * 4,
        scaleX: 1 + (1 - speech) * 0.018,
        scaleY: 1 + speech * 0.028,
        tailMode: "up",
        tailWag: sinWave(t) * 0.95,
        tailLift: speech * 0.65,
        mouthOpen: speech,
        mouthMode: "smile",
        blink: blinkEnvelope(t, 0.88, 0.07),
        pupilDx: Math.sin(t * Math.PI * 2) * 5,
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
        headTy: 6 - breathe * 3,
        headRot: -3,
        leftEarRot: 4,
        rightEarRot: -3,
        tailMode: "sit",
        tailWag: breathe * 0.2,
        scaleX: 1 - breathe * 0.008,
        scaleY: 1 + breathe * 0.012,
      };
    },
  },
  "resting-enter": {
    frames: 32,
    delayMs: 52,
    svg: (t) => renderRestingEnterFrameSvg(t),
  },
  resting: {
    frames: 40,
    delayMs: 70,
    svg: (t) => renderCurledSleepFrameSvg(sinWave(t), 1, 1),
  },
  "resting-exit": {
    frames: 30,
    delayMs: 62,
    svg: (t) => renderRestingExitFrameSvg(t),
  },
  greet: {
    frames: 24,
    delayMs: 40,
    frame: (t) => {
      // Joyful hop + waving front paw + happy ^ ^ eyes + upright wagging tail!
      const arc = Math.sin(t * Math.PI);
      const wave = Math.sin(t * Math.PI * 4);
      return {
        eyeMode: t > 0.12 && t < 0.88 ? "happy" : "normal",
        mouthMode: t > 0.15 && t < 0.85 ? "smile" : null,
        ty: -arc * 36,
        headRot: wave * 4.5,
        leftEarRot: -arc * 6,
        rightEarRot: arc * 6,
        gesturePaw: "wave",
        gesturePhase: wave,
        tailMode: "up",
        tailWag: wave * 0.95,
        scaleX: 1 - arc * 0.03,
        scaleY: 1 + arc * 0.05,
      };
    },
  },
  acknowledge: {
    frames: 20,
    delayMs: 40,
    frame: (t) => {
      const dip = Math.sin(t * Math.PI);
      return {
        eyeMode: t > 0.18 && t < 0.8 ? "happy" : "normal",
        mouthMode: t > 0.2 && t < 0.8 ? "smile" : null,
        headTy: dip * 22,
        headRot: -dip * 9,
        tailMode: "sit",
        tailWag: dip * 0.9,
        scaleX: 1 + dip * 0.04,
        scaleY: 1 - dip * 0.04,
      };
    },
  },
  celebrate: {
    frames: 32,
    delayMs: 38,
    frame: (t) => {
      const jump = Math.abs(Math.sin(t * Math.PI * 2));
      const wiggle = Math.sin(t * Math.PI * 4);
      return {
        eyeMode: "happy",
        mouthMode: "smile",
        ty: -jump * 42,
        headRot: wiggle * 7,
        gesturePaw: "celebrate",
        gesturePhase: jump,
        tailMode: "up",
        tailWag: wiggle,
        tailLift: jump,
        scaleX: 1 - jump * 0.03,
        scaleY: 1 + jump * 0.06,
      };
    },
  },
  error: {
    frames: 24,
    delayMs: 40,
    frame: (t) => {
      const decay = 1 - t;
      const shake = Math.sin(t * Math.PI * 6) * 14 * decay;
      return {
        eyeMode: t < 0.85 ? "error" : "normal",
        tx: shake,
        headRot: shake * 0.55,
        leftEarRot: -12 * decay,
        rightEarRot: 12 * decay,
        tailMode: "up",
        tailWag: shake * 0.04,
        tailLift: decay,
      };
    },
  },
  eat: {
    frames: 28,
    delayMs: 42,
    frame: (t) => {
      const chomp = Math.abs(Math.sin(t * Math.PI * 3));
      return {
        eyeMode: "happy",
        mouthOpen: chomp * 0.85,
        headTy: (1 - chomp) * 12,
        headRot: -3 + chomp * 4,
        tailMode: "sit",
        tailWag: Math.sin(t * Math.PI * 3) * 0.7,
        scaleX: 1 + (1 - chomp) * 0.04,
        scaleY: 1 - (1 - chomp) * 0.04,
      };
    },
  },
  petted: {
    frames: 32,
    delayMs: 48,
    frame: (t) => {
      const env = Math.sin(t * Math.PI);
      const purr = Math.sin(t * Math.PI * 6) * env;
      return {
        eyeMode: "happy",
        mouthMode: "smile",
        headTy: env * 14,
        headRot: Math.sin(t * Math.PI * 2) * 5.5 * env,
        leftEarRot: env * 8,
        rightEarRot: env * 8,
        tailMode: "up",
        tailWag: Math.sin(t * Math.PI * 4) * env,
        scaleX: 1 + env * 0.06 + purr * 0.015,
        scaleY: 1 - env * 0.06 - purr * 0.015,
      };
    },
  },
  held: {
    frames: 24,
    delayMs: 44,
    frame: (t) => {
      const swing = sinWave(t);
      return {
        pose: "held",
        walkPhase: t,
        pivotY: 130,
        ty: -10,
        rotate: swing * 8,
        headRot: -swing * 3,
        tailMode: "held",
        tailWag: swing,
        pupilDx: -swing * 12,
        pupilDy: 8,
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
  resting: { play: "loop", intro: "resting-enter", loop: "resting", outro: "resting-exit" },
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
    pixelsPerUnit: PIXELS_PER_UNIT,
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
