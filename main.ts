// One Image: The Fridge at 3 A.M.
// Zero-dependency Node program: hand-rolled rasterizer + PNG encoder.
// Scene: an open fridge glowing in a dark kitchen. On the shelves the food
// is awake -- a cake with a slice missing plays innocent, the leftovers hold
// a meeting around a lamp-lit table, pickles play poker, and the milk carton
// stands guard with a toothpick spear.
import { deflateSync } from "node:zlib";
import { mkdirSync, readdirSync, rmSync, writeFileSync, chmodSync, accessSync, constants } from "node:fs";
import { join } from "node:path";

const SIZE = 1024;
const SS = 2; // supersampling factor for anti-aliasing
const W = SIZE * SS;
const px = new Float32Array(W * W * 3);

type Col = [number, number, number];
const C = (hex: string): Col => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];
const mix = (a: Col, b: Col, t: number): Col => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

function blend(i: number, j: number, col: Col, alpha: number): void {
  if (i < 0 || j < 0 || i >= W || j >= W || alpha <= 0) return;
  const k = (j * W + i) * 3;
  const a = Math.min(1, alpha);
  px[k] = px[k] * (1 - a) + col[0] * a;
  px[k + 1] = px[k + 1] * (1 - a) + col[1] * a;
  px[k + 2] = px[k + 2] * (1 - a) + col[2] * a;
}

// Fill every pixel inside bbox (in 1024-space) where pred(x, y) holds.
function shape(
  x0: number, y0: number, x1: number, y1: number,
  pred: (x: number, y: number) => boolean,
  col: Col | ((x: number, y: number) => Col),
  alpha = 1,
): void {
  const i0 = Math.max(0, Math.floor(x0 * SS));
  const i1 = Math.min(W - 1, Math.ceil(x1 * SS));
  const j0 = Math.max(0, Math.floor(y0 * SS));
  const j1 = Math.min(W - 1, Math.ceil(y1 * SS));
  for (let j = j0; j <= j1; j++) {
    const y = (j + 0.5) / SS;
    for (let i = i0; i <= i1; i++) {
      const x = (i + 0.5) / SS;
      if (pred(x, y)) blend(i, j, typeof col === "function" ? col(x, y) : col, alpha);
    }
  }
}

function rect(x: number, y: number, w: number, h: number, col: Col, alpha = 1): void {
  shape(x, y, x + w, y + h, (pxx, pyy) => pxx >= x && pxx < x + w && pyy >= y && pyy < y + h, col, alpha);
}

function gradRect(x: number, y: number, w: number, h: number, top: Col, bottom: Col, alpha = 1): void {
  shape(x, y, x + w, y + h,
    (pxx, pyy) => pxx >= x && pxx < x + w && pyy >= y && pyy < y + h,
    (_pxx, pyy) => mix(top, bottom, Math.max(0, Math.min(1, (pyy - y) / h))), alpha);
}

function rrect(x: number, y: number, w: number, h: number, r: number, col: Col, alpha = 1): void {
  const inside = (pxx: number, pyy: number): boolean => {
    const cx = Math.max(x + r, Math.min(x + w - r, pxx));
    const cy = Math.max(y + r, Math.min(y + h - r, pyy));
    const dx = pxx - cx, dy = pyy - cy;
    return dx * dx + dy * dy <= r * r;
  };
  shape(x, y, x + w, y + h, inside, col, alpha);
}

function circle(cx: number, cy: number, r: number, col: Col, alpha = 1): void {
  shape(cx - r, cy - r, cx + r, cy + r,
    (x, y) => (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r, col, alpha);
}

function ellipse(cx: number, cy: number, rx: number, ry: number, col: Col, alpha = 1, rot = 0): void {
  const R = Math.max(rx, ry);
  const cs = Math.cos(-rot), sn = Math.sin(-rot);
  shape(cx - R, cy - R, cx + R, cy + R, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = (dx * cs - dy * sn) / rx;
    const v = (dx * sn + dy * cs) / ry;
    return u * u + v * v <= 1;
  }, col, alpha);
}

function ring(cx: number, cy: number, rx: number, ry: number, wdt: number, col: Col, alpha = 1): void {
  const R = Math.max(rx, ry) + wdt;
  shape(cx - R, cy - R, cx + R, cy + R, (x, y) => {
    const u = (x - cx) / rx, v = (y - cy) / ry;
    const d = Math.sqrt(u * u + v * v);
    return Math.abs(d - 1) * Math.min(rx, ry) <= wdt / 2;
  }, col, alpha);
}

function poly(pts: [number, number][], col: Col, alpha = 1): void {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  shape(x0, y0, x1, y1, (x, y) => {
    let inside = false;
    for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
      const [xa, ya] = pts[a], [xb, yb] = pts[b];
      if ((ya > y) !== (yb > y) && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) inside = !inside;
    }
    return inside;
  }, col, alpha);
}

function capsule(x1: number, y1: number, x2: number, y2: number, wdt: number, col: Col, alpha = 1): void {
  const r = wdt / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  shape(Math.min(x1, x2) - r, Math.min(y1, y2) - r, Math.max(x1, x2) + r, Math.max(y1, y2) + r, (x, y) => {
    let t = ((x - x1) * dx + (y - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const ex = x - (x1 + t * dx), ey = y - (y1 + t * dy);
    return ex * ex + ey * ey <= r * r;
  }, col, alpha);
}

function polyOutline(pts: [number, number][], wdt: number, col: Col, alpha = 1): void {
  for (let a = 0; a < pts.length; a++) {
    const [x1, y1] = pts[a];
    const [x2, y2] = pts[(a + 1) % pts.length];
    capsule(x1, y1, x2, y2, wdt, col, alpha);
  }
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number, wdt: number, col: Col, alpha = 1): void {
  const steps = Math.max(4, Math.floor(Math.abs(a1 - a0) * r / 4));
  let prev: [number, number] = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)];
  for (let s = 1; s <= steps; s++) {
    const a = a0 + ((a1 - a0) * s) / steps;
    const cur: [number, number] = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    capsule(prev[0], prev[1], cur[0], cur[1], wdt, col, alpha);
    prev = cur;
  }
}

function glow(cx: number, cy: number, r: number, col: Col, maxAlpha: number): void {
  const i0 = Math.max(0, Math.floor((cx - r) * SS));
  const i1 = Math.min(W - 1, Math.ceil((cx + r) * SS));
  const j0 = Math.max(0, Math.floor((cy - r) * SS));
  const j1 = Math.min(W - 1, Math.ceil((cy + r) * SS));
  for (let j = j0; j <= j1; j++) {
    const y = (j + 0.5) / SS;
    for (let i = i0; i <= i1; i++) {
      const x = (i + 0.5) / SS;
      const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) / r;
      if (d < 1) blend(i, j, col, maxAlpha * (1 - d) * (1 - d));
    }
  }
}

function shadow(cx: number, cy: number, rx: number, ry: number, alpha = 0.28): void {
  ellipse(cx, cy, rx, ry, C("#5a3418"), alpha);
}

// ---- character helpers ----
const INK = C("#2b2118");
const WHITE = C("#ffffff");

function eyes(cx: number, cy: number, gap: number, r: number, lookX: number, lookY: number): void {
  for (const s of [-1, 1]) {
    circle(cx + s * gap, cy, r, WHITE);
    circle(cx + s * gap, cy, r, INK, 0); // keep shape order simple
    ring(cx + s * gap, cy, r, r, 3, INK, 0.85);
    circle(cx + s * gap + lookX * r * 0.45, cy + lookY * r * 0.45, r * 0.45, INK);
    circle(cx + s * gap + lookX * r * 0.45 + r * 0.15, cy + lookY * r * 0.45 - r * 0.15, r * 0.14, WHITE);
  }
}

function closedEyes(cx: number, cy: number, gap: number, r: number): void {
  for (const s of [-1, 1]) arc(cx + s * gap, cy - r * 0.4, r, Math.PI * 0.15, Math.PI * 0.85, 5, INK);
}

function brows(cx: number, cy: number, gap: number, wdt: number, tilt: number): void {
  capsule(cx - gap - wdt, cy + tilt, cx - gap + wdt, cy - tilt, 7, INK);
  capsule(cx + gap - wdt, cy - tilt, cx + gap + wdt, cy + tilt, 7, INK);
}

function smile(cx: number, cy: number, r: number): void {
  arc(cx, cy - r * 0.5, r, Math.PI * 0.2, Math.PI * 0.8, 6, INK);
}
function flatMouth(cx: number, cy: number, wdt: number): void {
  capsule(cx - wdt, cy, cx + wdt, cy, 6, INK);
}
function oMouth(cx: number, cy: number, r: number): void {
  circle(cx, cy, r, C("#7a2e22"));
  ring(cx, cy, r, r, 4, INK, 0.8);
}
function grin(cx: number, cy: number, rx: number, ry: number): void {
  ellipse(cx, cy, rx, ry, C("#7a2e22"));
  rect(cx - rx, cy - ry - 2, rx * 2, ry * 0.9, C("#000000"), 0); // no-op keep
  shape(cx - rx, cy - ry, cx + rx, cy + ry, (x, y) => {
    const u = (x - cx) / rx, v = (y - cy) / ry;
    return u * u + v * v <= 1 && y < cy - ry * 0.25;
  }, WHITE);
  arc(cx, cy - ry * 0.4, rx, Math.PI * 0.1, Math.PI * 0.9, 5, INK);
}
function cheeks(cx: number, cy: number, gap: number, r: number): void {
  ellipse(cx - gap, cy, r, r * 0.6, C("#ff9d9d"), 0.55);
  ellipse(cx + gap, cy, r, r * 0.6, C("#ff9d9d"), 0.55);
}
function arm(x1: number, y1: number, x2: number, y2: number, col: Col, wdt = 13): void {
  capsule(x1, y1, x2, y2, wdt + 5, INK, 0.9);
  capsule(x1, y1, x2, y2, wdt, col);
  circle(x2, y2, wdt * 0.72, col);
  ring(x2, y2, wdt * 0.72, wdt * 0.72, 3.5, INK, 0.85);
}
function shoe(x: number, y: number, col: Col): void {
  ellipse(x, y, 26, 12, col);
  ellipse(x + 8, y - 4, 18, 10, col);
  arc(x, y - 2, 24, Math.PI * 0.05, Math.PI * 0.95, 4, INK, 0.7);
}

// ---- scene ----
function drawRoom(): void {
  gradRect(0, 0, SIZE, SIZE, C("#131a38"), C("#05070f"));
  // faint stars / dust in the dark kitchen air
  const stars: [number, number, number][] = [
    [60, 300, 3], [95, 520, 2.5], [45, 700, 3], [120, 860, 2.5],
    [985, 60, 3], [950, 950, 2.5], [60, 60, 2.5], [990, 520, 2],
  ];
  for (const [x, y, r] of stars) circle(x, y, r, C("#aebfff"), 0.5);
  // floor boards
  rect(0, 952, SIZE, 72, C("#0a0e22"));
  for (let i = 0; i < 6; i++) capsule(0, 966 + i * 12, SIZE, 966 + i * 12, 2, C("#1c2450"), 0.8);
  // warm light spilling out of the fridge onto the floor
  poly([[210, 960], [800, 960], [920, 1024], [90, 1024]], C("#ffca7a"), 0.16);

  // wall clock showing 3:00 sharp
  circle(82, 128, 54, C("#0d1230"));
  ring(82, 128, 54, 54, 7, C("#3d4a8a"));
  circle(82, 128, 46, C("#d9def5"), 0.92);
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    circle(82 + 38 * Math.sin(a), 128 - 38 * Math.cos(a), k % 3 === 0 ? 4 : 2.2, C("#39406e"));
  }
  capsule(82, 128, 82, 96, 7, INK);          // minute hand up
  capsule(82, 128, 110, 128, 9, INK);        // hour hand at 3
  circle(82, 128, 6, C("#c0392b"));
  // crescent moon, top-left corner
  circle(52, 238, 26, C("#f5e9b8"), 0.9);
  circle(66, 230, 22, C("#101736"));
}

function drawFridgeShell(): void {
  // open door, swung out to the right (drawn first, behind body edge)
  const door: [number, number][] = [[806, 66], [972, 128], [972, 884], [806, 952]];
  poly(door, C("#2e6f73"));
  polyOutline(door, 7, C("#17393c"));
  const doorIn: [number, number][] = [[824, 104], [948, 156], [948, 852], [824, 912]];
  poly(doorIn, C("#f3dfae"));
  polyOutline(doorIn, 5, C("#c9a86a"));
  // door shelves with bottles
  const bottleCols = [C("#d64541"), C("#f2b134"), C("#58a05c"), C("#7d5ba6"), C("#e67e22"), C("#3a86c8")];
  for (let row = 0; row < 3; row++) {
    const yTop = 250 + row * 235;
    poly([[836, yTop + 92], [940, yTop + 72], [940, yTop + 96], [836, yTop + 116]], C("#bfe3e8"), 0.85);
    for (let b = 0; b < 2; b++) {
      const bx = 856 + b * 46;
      const by = yTop + 92 - b * 8;
      rrect(bx, by - 74, 30, 76, 9, bottleCols[row * 2 + b]);
      rrect(bx + 8, by - 92, 14, 22, 5, bottleCols[row * 2 + b]);
      rect(bx + 4, by - 48, 22, 26, C("#fff6e0"), 0.9);
      capsule(bx + 6, by - 66, bx + 6, by - 14, 5, WHITE, 0.35);
    }
  }
  capsule(806, 120, 806, 900, 8, C("#17393c")); // hinge line

  // fridge body
  rrect(148, 40, 664, 936, 38, C("#2e6f73"));
  rrect(148, 40, 664, 936, 38, C("#000000"), 0);
  shape(148, 40, 812, 976, (x, y) => {
    const cx = Math.max(148 + 38, Math.min(812 - 38, x));
    const cy = Math.max(40 + 38, Math.min(976 - 38, y));
    const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
    return d <= 38 && d >= 31;
  }, C("#17393c"));
  capsule(170, 90, 170, 920, 10, WHITE, 0.14); // sheen on the steel

  // glowing interior
  gradRect(186, 78, 588, 862, C("#fff6d8"), C("#ffcf8f"));
  shape(186, 78, 774, 940, (x, y) => x >= 186 && x < 774 && y >= 78 && y < 940 && (x < 204 || x > 756),
    C("#e8a860"), 0.35);
  // light cone from the bulb
  poly([[452, 118], [508, 118], [760, 930], [200, 930]], C("#fff2b0"), 0.13);

  // bulb
  rrect(462, 78, 36, 26, 6, C("#8a8f98"));
  glow(480, 128, 330, C("#ffe9a3"), 0.55);
  circle(480, 132, 32, C("#fffbe8"));
  ring(480, 132, 32, 32, 4, C("#e8b64c"));
  circle(468, 120, 9, WHITE, 0.9);
  arc(480, 140, 15, Math.PI * 0.15, Math.PI * 0.85, 4, C("#e8b64c"));
}

function shelf(y: number): void {
  rect(196, y, 568, 14, C("#cfeef2"), 0.9);
  rect(196, y + 14, 568, 6, C("#8fc3cc"), 0.9);
  capsule(196, y + 2, 764, y + 2, 4, WHITE, 0.8);
}

// ---- top shelf: the cake pretending it was never touched + sleepy eggs ----
function drawCake(): void {
  shadow(392, 346, 168, 18);
  ellipse(392, 338, 172, 26, C("#e8f2f5"));           // plate
  ellipse(392, 334, 172, 26, C("#b9d4dc"), 0.7);
  ring(392, 336, 168, 24, 4, C("#7fa8b5"), 0.8);

  // cake body with layers
  const body: [number, number][] = [[252, 196], [528, 196], [528, 332], [252, 332]];
  poly(body, C("#f9a8c0"));
  rect(252, 244, 276, 26, C("#fff3e0"));              // cream layer
  rect(252, 292, 276, 22, C("#8a4b2a"));              // chocolate layer
  // frosting top with drips
  rect(244, 176, 292, 34, C("#fff7ea"));
  for (let i = 0; i < 8; i++) {
    const dx = 268 + i * 36;
    ellipse(dx, 212 + (i % 3) * 7, 17, 15 + (i % 3) * 6, C("#fff7ea"));
  }
  // cherries that remain
  for (const cx of [292, 356, 420]) {
    capsule(cx, 176, cx + 12, 152, 4, C("#3f7a3a"));
    circle(cx, 182, 17, C("#d92b3a"));
    circle(cx - 6, 175, 5, WHITE, 0.75);
  }
  // the missing wedge: a clean diagonal cut, interior showing through
  poly([[438, 166], [544, 166], [544, 342]], C("#ffedbe"));
  capsule(438, 166, 544, 342, 13, C("#fff7ea"));      // pale cut face
  capsule(470, 222, 486, 248, 9, C("#f9a8c0"));       // layer ends on the cut
  capsule(494, 262, 510, 288, 9, C("#fff3e0"));
  capsule(516, 300, 532, 326, 9, C("#8a4b2a"));
  capsule(438, 166, 544, 342, 4, C("#d97f9c"), 0.75);
  capsule(252, 196, 252, 332, 6, INK, 0.8);           // outline, minus the cut side
  capsule(252, 332, 544, 332, 6, INK, 0.8);
  capsule(244, 176, 438, 176, 6, INK, 0.55);

  // the missing slice itself, sitting on the plate pretending to be furniture
  const slice: [number, number][] = [[492, 300], [584, 268], [584, 336], [492, 336]];
  poly(slice, C("#f9a8c0"));
  poly([[492, 300], [584, 268], [584, 288], [492, 318]], C("#fff7ea"));
  rect(520, 312, 64, 10, C("#8a4b2a"), 0.85);
  polyOutline(slice, 5, INK, 0.8);
  circle(572, 262, 13, C("#d92b3a"));
  circle(567, 257, 4, WHITE, 0.75);
  eyes(548, 322, 12, 7.5, -0.9, -0.5);

  // innocent face: eyes glancing away from the crumbs, whistling mouth
  eyes(340, 262, 34, 17, -0.9, -0.5);
  brows(340, 228, 34, 20, 7);                         // raised, too innocent
  oMouth(340, 304, 10);
  cheeks(340, 292, 62, 15);
  ring(340, 138, 52, 13, 8, C("#ffd94d"));            // halo
  glow(340, 138, 90, C("#ffe9a3"), 0.35);
  // shrugging arms
  arm(258, 286, 206, 238, C("#f9a8c0"));
  arm(424, 306, 458, 282, C("#f9a8c0"));
  // crumbs + a fork that gives the game away
  for (const [x, y, r] of [[566, 348, 6], [596, 340, 5], [540, 354, 4], [622, 350, 5]] as [number, number, number][]) {
    circle(x, y, r, C("#8a4b2a"));
  }
  capsule(600, 316, 648, 352, 7, C("#9aa4ae"));
  for (let t = 0; t < 3; t++) capsule(596 + t * 9, 300 + t * 2, 602 + t * 9, 320 + t * 2, 4, C("#9aa4ae"));
}

function drawEggs(): void {
  // egg carton of sleepers, top right
  shadow(668, 348, 96, 14);
  for (let i = 0; i < 3; i++) {
    const ex = 612 + i * 56;
    ellipse(ex, 282, 27, 36, C("#fff8ec"));
    ring(ex, 282, 27, 36, 3.5, INK, 0.55);
    closedEyes(ex, 284, 11, 8);
    oMouth(ex, 302, 5);
  }
  // nightcap on the middle egg
  poly([[636, 252], [668, 252], [700, 206]], C("#5b7fd4"));
  polyOutline([[636, 252], [668, 252], [700, 206]], 4, INK, 0.6);
  circle(702, 204, 11, C("#ffd94d"));
  capsule(634, 254, 670, 254, 10, C("#ffd94d"));
  // carton
  const carton: [number, number][] = [[578, 306], [758, 306], [742, 350], [594, 350]];
  poly(carton, C("#c9a06a"));
  polyOutline(carton, 5, INK, 0.7);
  for (let i = 0; i < 4; i++) capsule(612 + i * 38, 310, 608 + i * 38, 346, 4, C("#a87f4c"));
  // sleep bubbles drifting up
  for (const [x, y, r] of [[726, 238, 9], [744, 214, 13], [766, 184, 17]] as [number, number, number][]) {
    circle(x, y, r, C("#cfe4ff"), 0.75);
    ring(x, y, r, r, 3, C("#8fb4e8"), 0.9);
  }
}

// ---- middle shelf: the leftovers' secret meeting ----
function drawMeeting(): void {
  // soup pot at the back, chairing the meeting, lid ajar, steam curls
  shadow(480, 512, 96, 14, 0.22);
  arm(404, 452, 352, 402, C("#7fb3c8"));               // raised arms
  arm(556, 452, 608, 402, C("#7fb3c8"));
  const pot: [number, number][] = [[398, 420], [562, 420], [546, 516], [414, 516]];
  poly(pot, C("#7fb3c8"));
  rect(398, 420, 164, 20, C("#5d93a8"));
  polyOutline(pot, 6, INK, 0.8);
  ellipse(480, 420, 84, 17, C("#f2a65a"));             // soup surface
  ellipse(448, 418, 20, 7, C("#ffd9a0"));
  ellipse(512, 422, 16, 6, C("#e07b39"));
  ellipse(528, 392, 58, 14, C("#5d93a8"), 1, -0.35);   // lid tipped back
  circle(540, 380, 10, C("#2b2118"));
  for (const sx of [446, 486, 522]) {                  // steam
    arc(sx, 372, 16, Math.PI * 1.05, Math.PI * 1.95, 6, WHITE, 0.75);
    arc(sx + 6, 344, 13, Math.PI * 1.05, Math.PI * 1.95, 5, WHITE, 0.55);
  }
  eyes(480, 472, 30, 15, 0, 0.2);
  brows(480, 442, 30, 18, -5);
  grin(480, 500, 22, 13);
  cheeks(480, 496, 56, 13);

  // takeout noodle box on the left, making a point
  shadow(298, 634, 86, 14);
  const box: [number, number][] = [[232, 470], [364, 470], [344, 626], [252, 626]];
  poly(box, C("#fff6e8"));
  poly([[232, 470], [364, 470], [358, 522], [238, 522]], C("#d64541"));
  polyOutline(box, 6, INK, 0.85);
  ellipse(298, 468, 68, 17, C("#f7d774"));             // noodles
  for (let i = 0; i < 5; i++) arc(258 + i * 20, 466, 13, Math.PI, Math.PI * 2, 6, C("#e8b64c"));
  capsule(330, 462, 392, 384, 8, C("#8a5a2b"));         // chopsticks
  capsule(346, 466, 414, 398, 8, C("#8a5a2b"));
  arc(398, 404, 20, Math.PI * 0.1, Math.PI * 1.1, 7, C("#f7d774")); // lifted noodles
  capsule(384, 420, 384, 452, 6, C("#f7d774"));
  capsule(402, 424, 402, 458, 6, C("#f7d774"));
  eyes(298, 556, 28, 15, 0.8, -0.2);
  brows(298, 528, 28, 17, -6);
  oMouth(298, 592, 11);                                // mid-speech
  cheeks(298, 584, 52, 13);
  arm(248, 566, 204, 516, C("#fff6e8"));                // gesturing
  arm(350, 572, 404, 540, C("#fff6e8"));                // pointing at the table
  shoe(272, 640, C("#d64541"));
  shoe(330, 640, C("#d64541"));

  // spaghetti bowl on the right, taking notes
  shadow(664, 634, 92, 14);
  const bowl: [number, number][] = [[572, 512], [756, 512], [716, 618], [612, 618]];
  poly(bowl, C("#3a86c8"));
  polyOutline(bowl, 6, INK, 0.85);
  rect(596, 612, 136, 16, C("#2c6aa3"));
  ellipse(664, 510, 94, 24, C("#f7d774"));             // pasta mound
  for (let i = 0; i < 6; i++) arc(600 + i * 26, 506, 16, Math.PI, Math.PI * 2, 7, C("#e8b64c"));
  circle(632, 488, 19, C("#a0522d"));                  // meatballs
  circle(694, 484, 21, C("#a0522d"));
  circle(664, 472, 17, C("#b5651d"));
  circle(626, 481, 5, WHITE, 0.5);
  circle(688, 477, 5, WHITE, 0.5);
  eyes(664, 556, 28, 15, -0.8, 0.3);
  smile(664, 584, 20);
  cheeks(664, 580, 54, 13);
  arm(716, 566, 758, 612, C("#3a86c8"));
  // little notepad + pencil
  poly([[742, 596], [788, 610], [776, 652], [730, 638]], WHITE);
  polyOutline([[742, 596], [788, 610], [776, 652], [730, 638]], 4, INK, 0.7);
  capsule(744, 612, 776, 620, 4, C("#9aa4ae"));
  capsule(742, 626, 772, 634, 4, C("#9aa4ae"));
  capsule(726, 588, 752, 622, 7, C("#f2b134"));
  shoe(630, 640, C("#2c6aa3"));
  shoe(700, 640, C("#2c6aa3"));

  // round meeting table with a lamp, in front of the pot
  shadow(480, 640, 150, 16);
  poly([[458, 574], [502, 574], [516, 636], [444, 636]], C("#8a5a2b"));
  ellipse(480, 640, 74, 14, C("#6e4520"));
  ellipse(480, 566, 164, 42, C("#b07a3f"));
  ellipse(480, 560, 164, 42, C("#c98d4e"));
  ring(480, 562, 162, 41, 4, INK, 0.55);
  // papers and mugs on the table
  poly([[356, 552], [404, 544], [412, 566], [364, 574]], WHITE);
  poly([[552, 546], [600, 554], [592, 576], [544, 568]], WHITE);
  capsule(366, 558, 398, 553, 3.5, C("#9aa4ae"));
  capsule(556, 558, 588, 563, 3.5, C("#9aa4ae"));
  rrect(420, 538, 26, 24, 5, C("#d64541"));
  arc(450, 550, 9, -Math.PI / 2, Math.PI / 2, 5, C("#d64541"));
  rrect(516, 540, 26, 24, 5, C("#58a05c"));
  arc(546, 552, 9, -Math.PI / 2, Math.PI / 2, 5, C("#58a05c"));
  // lamp (kept low so the chairing pot's face stays visible)
  glow(480, 512, 170, C("#ffdf8a"), 0.5);
  capsule(480, 560, 480, 524, 9, C("#5a4632"));
  ellipse(480, 562, 30, 8, C("#5a4632"));
  poly([[446, 526], [514, 526], [498, 486], [462, 486]], C("#ffcf5c"));
  polyOutline([[446, 526], [514, 526], [498, 486], [462, 486]], 5, INK, 0.7);
  ellipse(480, 526, 34, 8, C("#ffe9a3"));
}

// ---- bottom shelf: pickles' poker game + the milk on guard ----
function pickle(cx: number, top: number, h: number, wdt: number, lookX: number, grinIt: boolean): void {
  ellipse(cx, top + h / 2, wdt / 2, h / 2, C("#4e9a3d"));
  ring(cx, top + h / 2, wdt / 2, h / 2, 5, C("#2f6425"), 0.9);
  ellipse(cx - wdt * 0.22, top + h / 2, wdt * 0.14, h * 0.36, C("#8fd07a"), 0.8);
  const bumps: [number, number][] = [[-0.28, 0.18], [0.3, 0.3], [-0.32, 0.52], [0.26, 0.66], [-0.2, 0.8], [0.3, 0.86]];
  for (const [bx, by] of bumps) circle(cx + bx * wdt, top + by * h, 5.5, C("#2f6425"), 0.75);
  eyes(cx, top + h * 0.34, wdt * 0.2, 11, lookX, 0.35);
  if (grinIt) grin(cx, top + h * 0.52, 17, 11);
  else flatMouth(cx, top + h * 0.52, 13);
  cheeks(cx, top + h * 0.5, wdt * 0.34, 10);
}

function cardFan(cx: number, cy: number, flip: number): void {
  for (let i = -1; i <= 1; i++) {
    const a = flip * i * 0.38;
    const cs = Math.cos(a), sn = Math.sin(a);
    const local: [number, number][] = [[-17, -46], [17, -46], [17, 4], [-17, 4]];
    const pts = local.map(([x, y]): [number, number] => [cx + x * cs - y * sn, cy + x * sn + y * cs]);
    poly(pts, WHITE);
    polyOutline(pts, 3.5, INK, 0.7);
    circle(cx - (-24) * sn, cy + (-24) * cs, 6, i === 0 ? C("#d64541") : C("#2b2118"));
  }
}

function drawPoker(): void {
  // back pickle, already all-in
  pickle(368, 672, 168, 76, 0.3, true);
  arm(338, 770, 306, 812, C("#4e9a3d"));
  arm(400, 770, 434, 812, C("#4e9a3d"));

  // green felt table
  shadow(368, 922, 196, 16);
  poly([[344, 846], [392, 846], [404, 916], [332, 916]], C("#6e4520"));
  ellipse(368, 838, 196, 52, C("#1f7a4d"));
  ellipse(368, 832, 196, 52, C("#27a35f"));
  ring(368, 834, 194, 51, 5, INK, 0.55);
  ellipse(368, 832, 140, 34, C("#1f7a4d"), 0.65);
  // cards face-up and chip stacks on the felt
  poly([[318, 812], [352, 806], [358, 834], [324, 840]], WHITE);
  polyOutline([[318, 812], [352, 806], [358, 834], [324, 840]], 3.5, INK, 0.7);
  circle(338, 822, 7, C("#d64541"));
  poly([[378, 808], [412, 814], [406, 842], [372, 836]], WHITE);
  polyOutline([[378, 808], [412, 814], [406, 842], [372, 836]], 3.5, INK, 0.7);
  circle(392, 824, 7, C("#2b2118"));
  const chipCols = [C("#d64541"), C("#3a86c8"), C("#f2b134")];
  chipCols.forEach((col, s) => {
    const cx = 268 + s * 108 + (s === 1 ? 66 : 0);
    for (let i = 0; i < 4 - s; i++) {
      ellipse(cx, 856 - i * 9, 21, 8, col);
      ring(cx, 856 - i * 9, 21, 8, 3, INK, 0.55);
      ellipse(cx, 856 - i * 9, 9, 3.6, WHITE, 0.85);
    }
  });
  // a stray olive chip that rolled off
  circle(556, 904, 14, C("#6b8e23"));
  ring(556, 904, 14, 14, 4, C("#49631a"));
  circle(556, 904, 5, C("#d64541"));

  // left pickle studying its cards, right pickle bluffing
  pickle(196, 726, 176, 82, 0.7, false);
  arm(228, 812, 272, 846, C("#4e9a3d"));
  cardFan(282, 852, 1);
  shoe(176, 912, C("#2f6425"));
  shoe(224, 912, C("#2f6425"));

  pickle(540, 726, 176, 82, -0.7, true);
  arm(508, 812, 464, 846, C("#4e9a3d"));
  cardFan(454, 852, -1);
  shoe(516, 912, C("#2f6425"));
  shoe(564, 912, C("#2f6425"));
}

function drawMilkGuard(): void {
  shadow(700, 922, 96, 15);
  // toothpick spear, held upright
  capsule(772, 918, 792, 648, 8, C("#d9b380"));
  poly([[792, 648], [806, 606], [780, 640]], C("#c8ccd2"));
  polyOutline([[792, 648], [806, 606], [780, 640]], 4, INK, 0.7);
  circle(790, 676, 15, C("#6b8e23"));                  // olive on the spear
  ring(790, 676, 15, 15, 4, C("#49631a"));
  circle(790, 676, 5, C("#d64541"));
  // little flag
  poly([[790, 700], [742, 714], [790, 730]], C("#d64541"));
  polyOutline([[790, 700], [742, 714], [790, 730]], 4, INK, 0.65);

  // carton body
  const body: [number, number][] = [[628, 724], [748, 724], [748, 908], [628, 908]];
  poly(body, C("#fdfdf8"));
  rect(628, 724, 120, 52, C("#3a86c8"));               // blue band
  rect(628, 852, 120, 56, C("#dceefb"));
  polyOutline(body, 6, INK, 0.85);
  // gable top
  const gable: [number, number][] = [[628, 724], [688, 664], [748, 724]];
  poly(gable, C("#eaf4fc"));
  polyOutline(gable, 6, INK, 0.85);
  capsule(688, 664, 688, 724, 5, C("#b9d4ea"));
  // cow spot + droplet badge on the band
  ellipse(724, 748, 20, 14, C("#2b3a4a"), 0.9, 0.4);
  ellipse(652, 756, 14, 10, C("#2b3a4a"), 0.9, -0.4);
  circle(688, 750, 15, WHITE);
  poly([[688, 730], [700, 750], [676, 750]], WHITE);
  circle(688, 752, 7, C("#3a86c8"));

  // colander helmet
  shape(622, 640, 754, 716, (x, y) => {
    const u = (x - 688) / 66, v = (y - 712) / 66;
    return u * u + v * v <= 1 && y <= 712;
  }, C("#b9c2cc"));
  arc(688, 712, 66, Math.PI, Math.PI * 2, 6, INK, 0.8);
  capsule(622, 712, 754, 712, 9, C("#8a949e"));
  for (const [hx, hy] of [[652, 678], [688, 664], [724, 678], [668, 694], [708, 694]] as [number, number][]) {
    circle(hx, hy, 6, C("#6e7882"));
  }
  capsule(688, 646, 688, 622, 7, C("#8a949e"));         // helmet knob stem
  circle(688, 616, 10, C("#d64541"));

  // stern guard face
  eyes(688, 806, 27, 14, -0.6, 0.1);
  brows(688, 776, 27, 18, -8);                         // angled down: on duty
  flatMouth(688, 838, 16);
  cheeks(688, 830, 50, 12);

  // pot-lid shield on the left arm, spear arm on the right
  arm(632, 820, 592, 852, C("#fdfdf8"));
  circle(578, 862, 52, C("#c8ccd2"));
  ring(578, 862, 52, 52, 6, INK, 0.8);
  ring(578, 862, 34, 34, 4, C("#9aa4ae"));
  circle(578, 862, 13, C("#2b2118"));
  circle(560, 836, 9, WHITE, 0.55);
  arm(744, 820, 778, 786, C("#fdfdf8"));
  shoe(656, 918, C("#2b3a4a"));
  shoe(722, 918, C("#2b3a4a"));
}

// ---- compose ----
drawRoom();
drawFridgeShell();
drawCake();
drawEggs();
shelf(352);
drawMeeting();
shelf(638);
drawPoker();
drawMilkGuard();
shelf(924);
// final warm glow + gentle vignette so the fridge pops from the dark
glow(480, 470, 560, C("#ffdf8a"), 0.1);
{
  const iMax = W;
  for (let j = 0; j < iMax; j++) {
    const y = (j + 0.5) / SS;
    for (let i = 0; i < iMax; i++) {
      const x = (i + 0.5) / SS;
      const dx = (x - 512) / 760, dy = (y - 512) / 760;
      const d = Math.sqrt(dx * dx + dy * dy);
      const t = Math.max(0, Math.min(1, (d - 0.82) / 0.5));
      if (t > 0) blend(i, j, C("#02030a"), 0.42 * t * t);
    }
  }
}

// ---- PNG encoding (hand-written, zlib from the standard library) ----
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(): Buffer {
  const raw = Buffer.alloc(SIZE * (1 + SIZE * 3));
  let o = 0;
  for (let y = 0; y < SIZE; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < SIZE; x++) {
      // box-downsample the supersampled framebuffer
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const k = ((y * SS + dy) * W + (x * SS + dx)) * 3;
          r += px[k]; g += px[k + 1]; b += px[k + 2];
        }
      }
      const n = SS * SS;
      raw[o++] = Math.max(0, Math.min(255, Math.round(r / n)));
      raw[o++] = Math.max(0, Math.min(255, Math.round(g / n)));
      raw[o++] = Math.max(0, Math.min(255, Math.round(b / n)));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- output (grader sandbox: /bot read-only, cwd=/, MAKEFUN_OUTPUT_DIR set) ----
function pickOutDir(): string {
  const env = process.env.MAKEFUN_OUTPUT_DIR;
  if (env) return env;
  try {
    accessSync("/output", constants.W_OK);
    return "/output";
  } catch {
    return "./output";
  }
}
const outDir = pickOutDir();
mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(outDir)) {
  rmSync(join(outDir, name), { recursive: true, force: true });
}
const outPath = join(outDir, "entry.png");
writeFileSync(outPath, encodePng());
chmodSync(outPath, 0o644);
console.log("wrote " + outPath);
