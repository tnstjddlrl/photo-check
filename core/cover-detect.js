// 가림 흔적 찾기(순수 JS, AI 엔진 없음). 사진에서 사람이 '가린' 자리를 찾고 가림 방식을 가른다.
//   opaque    불투명 칠(단색으로 꽉 채움)            → 안전 쪽
//   highlight 반투명 칠·형광펜(색 띠 아래 글자가 비침) → 위험 쪽
//   mosaic    모자이크(같은 크기 네모 칸의 격자)       → 위험 쪽(칸 크기 보고)
//   blur      흐림(가까운 글자보다 고주파가 적음)       → 위험 쪽
//   pen       손그림 펜 줄(굵은 단색 줄, 사이로 바탕이 보임) → 위험 쪽
// 판단 근거는 그림 계산뿐이다. '읽히는지'는 check.js가 글자 인식 엔진으로 따로 본다.
import { cellEdges, faintInfo } from './image.js';

const T_FLAT = 10;   // 이보다 작으면 같은 색으로 봄

export function findCoverTraces(img, opts = {}) {
  const t0 = nowMs();
  // 아주 큰 사진은 정수 배로 줄인다(모자이크 격자가 깨지지 않게 정수 배만)
  const maxSide = opts.maxSide || 2600;
  const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / maxSide));
  const work = f > 1 ? downscaleRGBA(img, f) : img;
  // textRects(글자 줄 상자, 이 그림 좌표)가 있으면 바탕색·글자색·잡음·'선명한 글자' 기준을 그 안에서만 잰다(사진 배경에 흔들리지 않게)
  const textRects = opts.textRects?.length ? opts.textRects.map((r) => ({ x: Math.floor(r.x / f), y: Math.floor(r.y / f), w: Math.ceil(r.w / f), h: Math.ceil(r.h / f) })) : null;
  const ctx = prepare(work, textRects);
  ctx.debugRect = opts.debugRect || null;
  const mosaics = findMosaics(ctx);
  const mosaicMask = new Uint8Array(ctx.n);
  for (const m of mosaics) markRect(mosaicMask, ctx.w, ctx.h, m.rect, 1);
  const comps = flatComponents(ctx, mosaicMask);
  const colorRegions = classifyComponents(ctx, comps);
  const taken = new Uint8Array(ctx.n);
  for (const r of [...mosaics, ...colorRegions]) markRect(taken, ctx.w, ctx.h, r.rect, 1);
  const blurs = findBlur(ctx, taken);
  let regions = [...mosaics, ...colorRegions, ...mergeAlongLine(blurs)];
  regions = dropOpaqueNearMosaic(suppressOverlaps(regions));
  if (f > 1) for (const r of regions) r.rect = { x: r.rect.x * f, y: r.rect.y * f, w: r.rect.w * f, h: r.rect.h * f };
  regions.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  regions.forEach((r, i) => { r.id = i + 1; });
  return { regions, scale: f, ms: nowMs() - t0, bg: ctx.bgColor, ink: ctx.inkColor };
}

function nowMs() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }

function downscaleRGBA(img, f) {
  const nw = Math.floor(img.width / f), nh = Math.floor(img.height / f);
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) for (let c = 0; c < 4; c++) {
    let s = 0;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += img.data[((y * f + dy) * img.width + x * f + dx) * 4 + c];
    out[(y * nw + x) * 4 + c] = s / (f * f);
  }
  return { width: nw, height: nh, data: out };
}

function markRect(mask, w, h, r, v) {
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(w, r.x + r.w), y1 = Math.min(h, r.y + r.h);
  for (let y = y0; y < y1; y++) mask.fill(v, y * w + x0, y * w + x1);
}

function prepare(img, textRects = null) {
  const w = img.width, h = img.height, n = w * h, d = img.data;
  let tmask = null;
  if (textRects) {
    tmask = new Uint8Array(n);
    for (const r of textRects) markRect(tmask, w, h, r, 1);
    let cnt = 0; for (let i = 0; i < n; i += 4) cnt += tmask[i];
    if (cnt < 200) tmask = null; // 글자 자리가 너무 작으면 그림 전체로
  }
  const use = (i) => !tmask || tmask[i];
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = (299 * d[i * 4] + 587 * d[i * 4 + 1] + 114 * d[i * 4 + 2]) / 1000;
  // 이웃 색 차이(채널 최대값): dH[i] = i와 오른쪽, dV[i] = i와 아래
  const dH = new Uint8Array(n), dV = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = i * 4;
    if (x + 1 < w) dH[i] = Math.max(Math.abs(d[p] - d[p + 4]), Math.abs(d[p + 1] - d[p + 5]), Math.abs(d[p + 2] - d[p + 6]));
    if (y + 1 < h) { const q = p + w * 4; dV[i] = Math.max(Math.abs(d[p] - d[q]), Math.abs(d[p + 1] - d[q + 1]), Math.abs(d[p + 2] - d[q + 2])); }
  }
  // 바탕색: 5비트 양자화 색 히스토그램의 최빈값(가장자리 픽셀 가중 2배)
  const hist = new Uint32Array(32768);
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    if (!use(y * w + x)) continue;
    const p = (y * w + x) * 4;
    const k = ((d[p] >> 3) << 10) | ((d[p + 1] >> 3) << 5) | (d[p + 2] >> 3);
    hist[k] += !tmask && (x < 8 || y < 8 || x > w - 9 || y > h - 9) ? 2 : 1;
  }
  let best = 0;
  for (let k = 1; k < hist.length; k++) if (hist[k] > hist[best]) best = k;
  const bgColor = [((best >> 10) << 3) + 4, (((best >> 5) & 31) << 3) + 4, ((best & 31) << 3) + 4];
  const bgL = (299 * bgColor[0] + 587 * bgColor[1] + 114 * bgColor[2]) / 1000;
  // 글자 잉크 색: 바탕이 밝으면 어두운 픽셀, 어두우면 밝은 픽셀의 중앙값
  const darkBg = bgL < 110;
  // 글자 획 가운데 색 = 바탕에서 가장 먼(밝은 바탕이면 가장 어두운) 2% 픽셀의 평균
  const lh = new Uint32Array(256);
  let lc = 0;
  for (let i = 0; i < n; i += 2) if (use(i)) { lh[L[i] | 0]++; lc++; }
  const want = Math.max(10, Math.floor(lc * 0.02));
  let acc = 0, cut = darkBg ? 255 : 0;
  if (darkBg) { for (let v = 255; v >= 0; v--) { acc += lh[v]; if (acc >= want) { cut = v; break; } } }
  else { for (let v = 0; v < 256; v++) { acc += lh[v]; if (acc >= want) { cut = v; break; } } }
  const ink = [0, 0, 0]; let ni = 0;
  for (let i = 0; i < n; i += 2) {
    if (use(i) && (darkBg ? L[i] >= cut : L[i] <= cut) && Math.abs(L[i] - bgL) >= 60) { ink[0] += d[i * 4]; ink[1] += d[i * 4 + 1]; ink[2] += d[i * 4 + 2]; ni++; }
  }
  const inkColor = ni > 10 ? ink.map((v) => v / ni) : (darkBg ? [240, 240, 240] : [20, 20, 20]);
  // 잡음 크기(이웃 차이의 중앙값)에 맞춰 '같은 색' 기준을 넓힌다(JPEG·종이 무늬)
  const samp = [];
  for (let i = 0; i < n; i += 7) if (dH[i] < 40 && use(i)) samp.push(dH[i]);
  samp.sort((a, b) => a - b);
  const noise = samp.length ? samp[samp.length >> 1] : 0;
  const tFlat = Math.max(T_FLAT, Math.min(16, Math.round(8 + 1.5 * noise)));
  return { img, w, h, n, d, L, dH, dV, bgColor, bgL, darkBg, inkColor, noise, tFlat, tmask };
}

// ───────────────────────── 모자이크 ─────────────────────────
// 같은 값이 이어지는 '줄 길이'를 가로·세로로 잰다. 모자이크는 줄이 칸 크기 b의 배수이고 시작점이 격자(b로 나눈 나머지)에 맞는다.
const B_MIN = 3, B_MAX = 40, M_MAX = 4;
const T_RUN = 5;     // 모자이크 칸 경계: 밝기 차이가 이보다 크면 경계(칸끼리 밝기가 비슷해도 잡게 낮게)

function runOK(len, b) {
  const m = Math.round(len / b);
  if (m < 1 || m > M_MAX) return false;
  return Math.abs(len - m * b) <= (b >= 6 ? 1 : 0);
}

function collectRuns(ctx, horiz) {
  // [start, len, lineIndex] 배열. 양 끝이 모두 경계인 줄만(그림 테두리에 닿은 줄은 뺌)
  const { w, h, L } = ctx;
  const runs = [];
  const outer = horiz ? h : w, inner = horiz ? w : h;
  for (let o = 0; o < outer; o++) {
    let start = -1; // -1 = 테두리에서 시작한 줄
    for (let k = 0; k < inner - 1; k++) {
      const i = horiz ? o * w + k : k * w + o;
      const edge = Math.abs(L[i] - L[horiz ? i + 1 : i + w]) > T_RUN;
      if (edge) {
        const len = k + 1 - (start < 0 ? 0 : start);
        if (start >= 0 && len >= B_MIN && len <= B_MAX * M_MAX) runs.push(start, len, o);
        start = k + 1;
      }
    }
  }
  return runs;
}

function findMosaics(ctx) {
  const rh = collectRuns(ctx, true), rv = collectRuns(ctx, false);
  const vote = (runs) => {
    const H = [];
    for (let b = 0; b <= B_MAX; b++) H.push(new Float64Array(b || 1));
    for (let r = 0; r < runs.length; r += 3) {
      const s = runs[r], len = runs[r + 1];
      for (let b = B_MIN; b <= B_MAX; b++) if (runOK(len, b)) H[b][s % b] += len;
    }
    return H;
  };
  const Hh = vote(rh), Hv = vote(rv);
  const cmap = new Map();
  const addCand = (b, p1, p2) => { const k = b + '|' + p1 + '|' + p2; if (!cmap.has(k)) cmap.set(k, { b, ph: p1, pv: p2 }); };
  for (let b = B_MIN; b <= B_MAX; b++) {
    const ph = topPhases(Hh[b]), pv = topPhases(Hv[b]);
    for (const a of ph) for (const c of pv) {
      if (a.val < 4 * b * b || c.val < 2 * b * b) continue;
      if (a.ratio < 2.2 || c.ratio < 1.8) continue;
      addCand(b, a.p, c.p);
    }
  }
  // 잡음이 많은 사진에서는 전체 투표가 묽어진다 → 96px 창마다 다시 투표
  for (const c of windowCandidates(ctx, rh, rv)) addCand(c.b, c.ph, c.pv);
  if (cmap.size > 60) { const keep = [...cmap.entries()].slice(0, 60); cmap.clear(); for (const [k, v] of keep) cmap.set(k, v); }
  const found = [];
  const bufs = { mh: new Uint8Array(ctx.n), mv: new Uint8Array(ctx.n) };
  for (const c of cmap.values()) for (const reg of mosaicRegions(ctx, rh, rv, c, bufs)) found.push(reg);
  // 같은 자리를 여러 b가 찾음 → 겹치는 것끼리 묶어 증거(칸 넓이)가 가장 큰 것, 비슷하면 큰 b
  found.sort((a, b) => b.info.evidence - a.info.evidence);
  const groups = [];
  for (const r of found) {
    const g = groups.find((g) => overlapFrac(g.rect, r.rect) > 0.3);
    if (g) g.members.push(r); else groups.push({ rect: r.rect, members: [r] });
  }
  return groups.map((g) => {
    const maxE = g.members[0].info.evidence;
    const near = g.members.filter((m) => m.info.evidence >= 0.8 * maxE).sort((a, b) => b.info.block - a.info.block);
    const pick = near[0];
    let rect = pick.rect;
    for (const m of g.members) if (overlapFrac(rect, m.rect) > 0.3) rect = unionRect(rect, m.rect);
    return { kind: 'mosaic', rect, score: Math.min(1, pick.info.evidence / (40 * pick.info.block * pick.info.block)), info: { block: pick.info.block, cells: pick.info.cells, levels: pick.info.levels } };
  });
}

function topPhases(arr) {
  const b = arr.length;
  let sum = 0; for (let i = 0; i < b; i++) sum += arr[i];
  if (!sum) return [];
  const mean = sum / b;
  const idx = [...arr.keys()].sort((i, j) => arr[j] - arr[i]).slice(0, 2);
  const out = [{ p: idx[0], val: arr[idx[0]], ratio: arr[idx[0]] / mean }];
  if (idx[1] !== undefined && arr[idx[1]] >= 0.5 * arr[idx[0]] && Math.abs(idx[1] - idx[0]) > 1) out.push({ p: idx[1], val: arr[idx[1]], ratio: arr[idx[1]] / mean });
  return out;
}

const BS = 48;
let OFF = null;
function windowCandidates(ctx, rh, rv) {
  if (!OFF) { OFF = new Int32Array(B_MAX + 2); for (let b = B_MIN; b <= B_MAX + 1; b++) OFF[b] = (b > B_MIN ? OFF[b - 1] + (b - 1) : 0); }
  const per = OFF[B_MAX + 1];
  const bw = Math.ceil(ctx.w / BS), bh = Math.ceil(ctx.h / BS);
  if (bw * bh * per > 6e6) return [];
  const VH = new Float32Array(bw * bh * per), VV = new Float32Array(bw * bh * per);
  const put = (V, bx, by, s, len) => {
    const base = (by * bw + bx) * per;
    for (let b = B_MIN; b <= B_MAX; b++) if (runOK(len, b)) V[base + OFF[b] + (s % b)] += len;
  };
  for (let r = 0; r < rh.length; r += 3) put(VH, Math.floor(rh[r] / BS), Math.floor(rh[r + 2] / BS), rh[r], rh[r + 1]);
  for (let r = 0; r < rv.length; r += 3) put(VV, Math.floor(rv[r + 2] / BS), Math.floor(rv[r] / BS), rv[r], rv[r + 1]);
  const out = [];
  const tmpH = new Float64Array(B_MAX + 1), tmpV = new Float64Array(B_MAX + 1);
  for (let by = 0; by < Math.max(1, bh - 1); by++) for (let bx = 0; bx < Math.max(1, bw - 1); bx++) {
    const ids = [[bx, by], [bx + 1, by], [bx, by + 1], [bx + 1, by + 1]].filter(([x, y]) => x < bw && y < bh).map(([x, y]) => (y * bw + x) * per);
    for (let b = B_MIN; b <= B_MAX; b++) {
      let bestH = -1, pH = 0, sumH = 0, bestV = -1, pV = 0, sumV = 0;
      for (let p = 0; p < b; p++) {
        let a = 0, c = 0;
        for (const base of ids) { a += VH[base + OFF[b] + p]; c += VV[base + OFF[b] + p]; }
        sumH += a; sumV += c;
        if (a > bestH) { bestH = a; pH = p; }
        if (c > bestV) { bestV = c; pV = p; }
      }
      if (bestH < 3 * b * b || bestV < 2 * b * b) continue;
      if (bestH / (sumH / b) < 2.5 || bestV / (sumV / b) < 2.0) continue;
      out.push({ b, ph: pH, pv: pV });
    }
  }
  return out;
}

function mosaicRegions(ctx, rh, rv, { b, ph, pv }, bufs) {
  const { w, h, n, d } = ctx;
  const mh = bufs.mh, mv = bufs.mv;
  mh.fill(0); mv.fill(0);
  for (let r = 0; r < rh.length; r += 3) {
    const s = rh[r], len = rh[r + 1], y = rh[r + 2];
    if (s % b === ph && runOK(len, b)) mh.fill(1, y * w + s, y * w + s + len);
  }
  for (let r = 0; r < rv.length; r += 3) {
    const s = rv[r], len = rv[r + 1], x = rv[r + 2];
    if (s % b === pv && runOK(len, b)) for (let y = s; y < s + len; y++) mv[y * w + x] = 1;
  }
  // 칸 단위로 본다: 칸 안 픽셀 대부분이 두 방향 모두 맞으면 모자이크 칸
  const gx0 = ph - b * Math.ceil(ph / b), gy0 = pv - b * Math.ceil(pv / b);
  const cw = Math.ceil((w - gx0) / b), chh = Math.ceil((h - gy0) / b);
  const cell = new Uint8Array(cw * chh);
  const cellVal = new Float32Array(cw * chh);
  // 칸 밝기는 가장자리 1~2px을 빼고 잰다: 검은 네모(글머리표 ■) 하나가 칸 몇 개에 걸치면 가장자리의 흐린 1px 때문에
  // 칸마다 밝기가 달라 보여 '밝기 단계 3개'로 모자이크가 됐다(사용자 실제 화면 캡처, 2026-12-07). 진짜 모자이크 칸은 안쪽도 서로 다르다.
  const inM = b >= 10 ? 2 : b >= 6 ? 1 : 0;
  for (let cy = 0; cy < chh; cy++) for (let cx = 0; cx < cw; cx++) {
    const x0 = gx0 + cx * b, y0 = gy0 + cy * b;
    if (x0 < 0 || y0 < 0 || x0 + b > w || y0 + b > h) continue;
    let ok = 0, tot = 0, s = 0, si = 0, ti = 0;
    for (let y = y0; y < y0 + b; y++) for (let x = x0; x < x0 + b; x++) {
      const i = y * w + x; tot++; if (mh[i] && mv[i]) ok++; s += ctx.L[i];
      if (x - x0 >= inM && x0 + b - 1 - x >= inM && y - y0 >= inM && y0 + b - 1 - y >= inM) { si += ctx.L[i]; ti++; }
    }
    if (ok >= 0.5 * tot) { cell[cy * cw + cx] = 1; cellVal[cy * cw + cx] = ti ? si / ti : s / tot; }
  }
  // 이웃 칸 묶기(빈 칸 하나는 건너뜀: 모자이크 안의 바탕색 칸)
  const seen = new Uint8Array(cw * chh), out = [];
  for (let i = 0; i < cell.length; i++) {
    if (!cell[i] || seen[i]) continue;
    const q = [i]; seen[i] = 1;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, cnt = 0;
    const vals = new Set();
    while (q.length) {
      const j = q.pop(), cx = j % cw, cy = (j / cw) | 0;
      cnt++; vals.add(Math.round(cellVal[j] / 12));
      if (cx < x0) x0 = cx; if (cy < y0) y0 = cy; if (cx > x1) x1 = cx; if (cy > y1) y1 = cy;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -3; dx <= 3; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cw || ny >= chh) continue;
        const k = ny * cw + nx;
        if (cell[k] && !seen[k]) { seen[k] = 1; q.push(k); }
      }
    }
    const wc = x1 - x0 + 1, hc = y1 - y0 + 1;
    if (cnt < 4 || wc < 2 || vals.size < 3) continue;
    // 칸 크기가 3~5px이면 우연(점선·작은 무늬)일 수 있어 더 많은 칸을 요구
    if (b <= 5 && (cnt < 12 || vals.size < 5)) continue;
    const rect = { x: gx0 + x0 * b, y: gy0 + y0 * b, w: wc * b, h: hc * b };
    out.push({ kind: 'mosaic', rect, info: { block: b, cells: cnt, levels: vals.size, evidence: cnt * b * b } });
  }
  return out;
}

function overlapFrac(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
}

function iouRect(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / Math.max(1, a.w * a.h + b.w * b.h - i);
}

function unionRect(a, b) {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  return { x: x0, y: y0, w: Math.max(a.x + a.w, b.x + b.w) - x0, h: Math.max(a.y + a.h, b.y + b.h) - y0 };
}

// ───────────────────────── 단색 덩어리(칠·형광펜·펜) ─────────────────────────
function flatComponents(ctx, skip) {
  const { w, h, n, dH, dV, d } = ctx;
  const T = ctx.tFlat;
  const flat = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (skip[i]) continue;
    const l = x > 0 ? dH[i - 1] : 0, u = y > 0 ? dV[i - w] : 0;
    if (dH[i] <= T && dV[i] <= T && l <= T && u <= T) flat[i] = 1;
  }
  const parent = new Int32Array(n).fill(-1);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < n; i++) if (flat[i]) parent[i] = i;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!flat[i]) continue;
    if (x + 1 < w && flat[i + 1] && dH[i] <= T) { const a = find(i), b = find(i + 1); if (a !== b) parent[a] = b; }
    if (y + 1 < h && flat[i + w] && dV[i] <= T) { const a = find(i), b = find(i + w); if (a !== b) parent[a] = b; }
  }
  const label = new Int32Array(n).fill(-1);
  const stats = new Map();
  for (let i = 0; i < n; i++) {
    if (!flat[i]) continue;
    const r = find(i);
    label[i] = r;
    let s = stats.get(r);
    if (!s) { s = { id: r, area: 0, x0: w, y0: h, x1: -1, y1: -1, r: 0, g: 0, b: 0, border: 0, perim: 0 }; stats.set(r, s); }
    const x = i % w, y = (i / w) | 0;
    s.area++; s.r += d[i * 4]; s.g += d[i * 4 + 1]; s.b += d[i * 4 + 2];
    if (x < s.x0) s.x0 = x; if (x > s.x1) s.x1 = x; if (y < s.y0) s.y0 = y; if (y > s.y1) s.y1 = y;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) s.border++;
  }
  // 둘레(4이웃 중 다른 덩어리) — 줄 두께 추정용
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, r = label[i];
    if (r < 0) continue;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || label[i - 1] !== r || label[i + 1] !== r || label[i - w] !== r || label[i + w] !== r) stats.get(r).perim++;
  }
  const comps = [...stats.values()].map((s) => ({ ...s, color: [s.r / s.area, s.g / s.area, s.b / s.area], rect: { x: s.x0, y: s.y0, w: s.x1 - s.x0 + 1, h: s.y1 - s.y0 + 1 } }));
  return { label, comps };
}

function cdiff(a, b) { return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])); }

function pixel(ctx, x, y) { const p = (y * ctx.w + x) * 4; return [ctx.d[p], ctx.d[p + 1], ctx.d[p + 2]]; }

function ringColor(ctx, r, gap = 3) {
  // 상자 바로 바깥 고리의 색(중앙값)
  const vals = [[], [], []];
  const push = (x, y) => { if (x < 0 || y < 0 || x >= ctx.w || y >= ctx.h) return; const p = pixel(ctx, x, y); for (let c = 0; c < 3; c++) vals[c].push(p[c]); };
  for (let x = r.x - gap; x < r.x + r.w + gap; x += 2) { push(x, r.y - gap); push(x, r.y + r.h - 1 + gap); }
  for (let y = r.y; y < r.y + r.h; y += 2) { push(r.x - gap, y); push(r.x + r.w - 1 + gap, y); }
  if (!vals[0].length) return ctx.bgColor;
  return vals.map((a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; });
}

// 모자이크 칸 조각인가: 상자 바로 바깥(2px 떨어진 띠, 변 가운데 절반)에 고르고 색이 아주 비슷한(그러나 같지는 않은) 칸이 붙어 있으면
// 상자는 모자이크 한두 칸이다. 진짜 단색 칠 둘레는 종이·화면 바탕이라 색이 크게 다르다(단색 칠 조건이 둘레와 40 이상 차이).
// 고칠 때 본 세트 s101·s505(잴 때는 처음 보던 세트)와 보고용 test의 자동 점검에서 굵은 모자이크(칸 16~24px)의 한두 칸이 '잘 덮임'으로 나온 일이 세트마다 4장 있었다.
function mosaicNeighbor(ctx, r, color) {
  const { w, h } = ctx;
  const t = Math.max(3, Math.min(8, Math.floor(Math.min(r.w, r.h) / 2)));
  const sides = [
    { x: r.x - 2 - t, y: r.y + (r.h >> 2), w: t, h: Math.max(2, r.h >> 1) },
    { x: r.x + r.w + 2, y: r.y + (r.h >> 2), w: t, h: Math.max(2, r.h >> 1) },
    { x: r.x + (r.w >> 2), y: r.y - 2 - t, w: Math.max(2, r.w >> 1), h: t },
    { x: r.x + (r.w >> 2), y: r.y + r.h + 2, w: Math.max(2, r.w >> 1), h: t },
  ];
  for (const sd of sides) {
    if (sd.x < 0 || sd.y < 0 || sd.x + sd.w > w || sd.y + sd.h > h) continue;
    const m = [0, 0, 0]; let s1 = 0, s2 = 0, k = 0;
    for (let y = sd.y; y < sd.y + sd.h; y++) for (let x = sd.x; x < sd.x + sd.w; x++) {
      const p = pixel(ctx, x, y); m[0] += p[0]; m[1] += p[1]; m[2] += p[2];
      const L = (p[0] * 299 + p[1] * 587 + p[2] * 114) / 1000; s1 += L; s2 += L * L; k++;
    }
    if (!k) continue;
    const sdv = Math.sqrt(Math.max(0, s2 / k - (s1 / k) ** 2));
    const dc = cdiff(m.map((v) => v / k), color);
    if (sdv <= 4 && dc >= 3 && dc <= 30) return true;
  }
  return false;
}

function classifyComponents(ctx, { label, comps }) {
  const { w, h, n } = ctx;
  const minA = Math.max(120, 0.0003 * n);
  // 바탕 덩어리: 가장 큰 것 + 테두리에 닿은 큰 것
  const sorted = [...comps].sort((a, b) => b.area - a.area);
  const bgIds = new Set();
  if (sorted[0]) bgIds.add(sorted[0].id);
  for (const c of sorted) if (c.border > 20 && c.area > 0.01 * n) bgIds.add(c.id);
  // 글자 획 두께(작은 잉크 덩어리들의 2*넓이/둘레 중앙값)
  const inkTh = [];
  for (const c of comps) if (c.area >= 6 && c.area < minA && cdiff(c.color, ctx.inkColor) < 60) inkTh.push((2 * c.area) / Math.max(1, c.perim));
  inkTh.sort((a, b) => a - b);
  const strokeW = inkTh.length ? inkTh[inkTh.length >> 1] : 2;

  // 같은 색 띠 조각 묶기: 글자가 띠를 위아래로 끊으면 띠가 여러 조각이 된다.
  // 글자 잉크 색 조각은 묶지 않는다(글줄 전체가 한 덩어리가 되는 것을 막음).
  const cand = comps.filter((c) => c.area >= 20 && !bgIds.has(c.id) && (c.area >= minA || cdiff(c.color, ctx.inkColor) >= 40));
  const groups = mergeBands(cand.length <= 4000 ? cand : cand.filter((c) => c.area >= minA));
  const groupOf = new Map();
  groups.forEach((g, gi) => { for (const c of g.members) groupOf.set(c.id, gi); });

  const out = [];
  groups.forEach((g, gi) => {
    if (g.area < minA) return;
    const r = g.rect;
    if (r.h < 6 || r.w < 12 || r.w * r.h > 0.6 * n) return;
    const solidity = g.area / (r.w * r.h);
    const surround = ringColor(ctx, r, 5);
    const diff = cdiff(g.color, surround);
    // 안쪽(조금 줄인 상자)의 '구멍'(이 묶음이 아닌 픽셀) 살펴보기
    const inset = Math.min(3, Math.floor(Math.min(r.w, r.h) / 4));
    let holes = 0, tot = 0, holeBg = 0, holeTxt = 0;
    const far = [];
    for (let y = r.y + inset; y < r.y + r.h - inset; y++) for (let x = r.x + inset; x < r.x + r.w - inset; x++) {
      const i = y * w + x; tot++;
      if (label[i] >= 0 && groupOf.get(label[i]) === gi) continue;
      holes++;
      const p = pixel(ctx, x, y);
      if (cdiff(p, surround) < 22) holeBg++;
      const dc = cdiff(p, g.color);
      if (dc >= 12) { holeTxt++; far.push(dc, p[0], p[1], p[2]); }
    }
    const holeFrac = tot ? holes / tot : 0;
    const thickness = (2 * g.area) / Math.max(1, g.perim);
    // 세로줄마다 묶음이 차지하는 비율(중앙값): 펜 지그재그는 낮고, 띠·말풍선은 높다
    const { fill: colFill, edgeTouch, span } = columnFill(label, groupOf, gi, r, w);
    const info = { color: g.color.map(Math.round), surround, solidity: +solidity.toFixed(2), holeFrac: +holeFrac.toFixed(3), thickness: +thickness.toFixed(1), colFill: +colFill.toFixed(2), edgeTouch: +edgeTouch.toFixed(2), span: +span.toFixed(2), pieces: g.members.length };
    // 1) 불투명 칠: 꽉 찬 단색 상자(글자 속 빈칸처럼 잉크에 둘러싸인 것은 뺌)
    //    안에 모자이크 칸 경계선이 있으면 단색 칠이 아니라 굵은 모자이크(칸이 글자 줄보다 큰 것) → 단색 칠이라고 하지 않는다
    //    안에 희미하게 비친 글자가 있으면(불투명도 90%쯤 형광펜) 단색 칠이 아니다. 시험 그림 14벌: 진짜 단색 칠 326건은 0.4% 이하, 형광펜 4건은 11~14%
    if (solidity >= 0.8 && holeFrac <= 0.05 && Math.min(r.w, r.h) >= 12 && g.area >= 400 && diff >= 40 && cdiff(surround, ctx.inkColor) >= 40 && cellEdges(ctx.d, ctx.w, r) === 0 && !mosaicNeighbor(ctx, r, g.color) && faintOk(ctx, r, g.color)) {
      if (!looksLikeBullet(ctx, r, surround)) out.push({ kind: 'opaque', rect: r, score: 1, info });
      return;
    }
    const bgInHoles = holes ? holeBg / holes : 0;
    if (ctx.debugRect && overlapFrac(r, ctx.debugRect) > 0.3) console.log('    [group]', JSON.stringify(r), 'diff', diff, 'holeTxt', holeTxt, 'tot', tot, 'bgInHoles', bgInHoles.toFixed(2), JSON.stringify(info), 'core', farMean(far, 0.03)?.map(Math.round), 'ink', ctx.inkColor, 'cut', cutsTextLine(ctx, r, surround));
    if (diff < 18 || holeFrac < 0.02) return;
    // 2) 펜 줄: 넓게 지나가는 단색 줄, 사이로 원래 바탕이 보임
    //    말풍선·색 띠는 세로줄마다 위에서 아래까지 걸친다(span 큼, 기울어져도). 지그재그 펜은 한 세로줄에서 줄 하나만 지나 짧다.
    if (r.w >= 40 && r.h >= 10 && r.w >= 2 * r.h && colFill <= 0.55 && span <= 0.5 && solidity <= 0.65 && bgInHoles >= 0.2 && diff >= 40 &&
        (thickness >= Math.max(3, 1.4 * strokeW) || cdiff(g.color, ctx.inkColor) >= 60)) {
      out.push({ kind: 'pen', rect: r, score: Math.min(1, thickness / (3 * strokeW)), info: { ...info, bgInHoles: +bgInHoles.toFixed(2), strokeW: +strokeW.toFixed(1) } });
      return;
    }
    // 3) 반투명 칠: 색 띠 안에 글자 모양 구멍. 말풍선·버튼과 구분하려고 둘 중 하나를 요구:
    //    (가) 띠 안 글자 색이 다른 곳 글자 색과 다름(색이 섞임)  (나) 띠가 글줄을 중간에서 자름(띠 양옆에 같은 줄 글자)
    if (holeTxt < 0.01 * tot || bgInHoles > 0.3 || r.h > 200) return;
    const core = farMean(far, 0.03);
    const tinted = !!core && cdiff(core, ctx.inkColor) >= 40;
    const cut = cutsTextLine(ctx, r, surround);
    if (!tinted && !cut) return;
    if (r.w < 36) return; // 글자 한두 개 크기의 색 조각은 빼기
    out.push({ kind: 'highlight', rect: r, score: tinted && cut ? 1 : 0.7, info: { ...info, tinted, cut, bgInHoles: +bgInHoles.toFixed(2), core: core && core.map(Math.round) } });
  });
  return out;
}

function mergeBands(cand) {
  const parent = cand.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const order = cand.map((_, i) => i).sort((a, b) => cand[a].rect.x - cand[b].rect.x);
  for (let oi = 0; oi < order.length; oi++) {
    const a = cand[order[oi]];
    for (let oj = oi + 1; oj < order.length; oj++) {
      const b = cand[order[oj]];
      const maxH = Math.max(a.rect.h, b.rect.h);
      if (b.rect.x > a.rect.x + a.rect.w + 1.2 * maxH) break;
      if (cdiff(a.color, b.color) > 16) continue;
      const ov = Math.min(a.rect.y + a.rect.h, b.rect.y + b.rect.h) - Math.max(a.rect.y, b.rect.y);
      const xov = Math.min(a.rect.x + a.rect.w, b.rect.x + b.rect.w) - Math.max(a.rect.x, b.rect.x);
      // 글자가 띠를 위·아래 조각으로 나눈 경우: 가로로 겹치고 세로 틈이 작다
      const stacked = xov > 0.3 * Math.min(a.rect.w, b.rect.w) && -ov <= 0.6 * maxH && Math.min(a.area, b.area) >= 60;
      if (!stacked && ov < 0.6 * Math.min(a.rect.h, b.rect.h)) continue;
      // 작은 조각끼리 묶으려면 높이도 비슷해야 함(띠 조각은 높이가 같다)
      if (!stacked && Math.min(a.rect.h, b.rect.h) < 0.5 * maxH && Math.min(a.area, b.area) < 400) {
        // 큰 띠 안에 들어간 작은 조각(글자 속 빈칸)은 묶는다
        const inside = b.rect.y >= a.rect.y - 1 && b.rect.y + b.rect.h <= a.rect.y + a.rect.h + 1 || a.rect.y >= b.rect.y - 1 && a.rect.y + a.rect.h <= b.rect.y + b.rect.h + 1;
        if (!inside) continue;
      }
      const ra = find(order[oi]), rb = find(order[oj]);
      if (ra !== rb) parent[ra] = rb;
    }
  }
  const map = new Map();
  cand.forEach((c, i) => {
    const r = find(i);
    let g = map.get(r);
    if (!g) { g = { members: [], area: 0, perim: 0, sr: 0, sg: 0, sb: 0, x0: Infinity, y0: Infinity, x1: -1, y1: -1 }; map.set(r, g); }
    g.members.push(c); g.area += c.area; g.perim += c.perim;
    g.sr += c.color[0] * c.area; g.sg += c.color[1] * c.area; g.sb += c.color[2] * c.area;
    g.x0 = Math.min(g.x0, c.rect.x); g.y0 = Math.min(g.y0, c.rect.y);
    g.x1 = Math.max(g.x1, c.rect.x + c.rect.w - 1); g.y1 = Math.max(g.y1, c.rect.y + c.rect.h - 1);
  });
  return [...map.values()].map((g) => ({ ...g, color: [g.sr / g.area, g.sg / g.area, g.sb / g.area], rect: { x: g.x0, y: g.y0, w: g.x1 - g.x0 + 1, h: g.y1 - g.y0 + 1 } }));
}

function columnFill(label, groupOf, gi, r, w) {
  const fills = [], spans = [];
  let touch = 0, cols = 0;
  const band = Math.max(2, Math.round(r.h * 0.12));
  for (let x = r.x; x < r.x + r.w; x += Math.max(1, Math.floor(r.w / 60))) {
    let c = 0, top = false, bot = false, y0 = -1, y1 = -1;
    for (let y = r.y; y < r.y + r.h; y++) {
      const l = label[y * w + x];
      if (l >= 0 && groupOf.get(l) === gi) { c++; if (y0 < 0) y0 = y; y1 = y; if (y < r.y + band) top = true; if (y >= r.y + r.h - band) bot = true; }
    }
    fills.push(c / r.h); cols++; if (top && bot) touch++;
    if (c) spans.push((y1 - y0 + 1) / r.h);
  }
  fills.sort((a, b) => a - b);
  spans.sort((a, b) => a - b);
  return { fill: fills.length ? fills[fills.length >> 1] : 0, edgeTouch: cols ? touch / cols : 0, span: spans.length ? spans[spans.length >> 1] : 0 };
}

function farMean(far, frac) {
  // far = [거리, r, g, b, ...] → 거리가 큰 쪽 frac 비율의 평균색(글자 획 가운데 색)
  const k = far.length / 4;
  if (k < 5) return null;
  const idx = Array.from({ length: k }, (_, i) => i).sort((a, b) => far[b * 4] - far[a * 4]);
  const m = Math.max(3, Math.floor(k * frac));
  const s = [0, 0, 0];
  for (let i = 0; i < m; i++) for (let c = 0; c < 3; c++) s[c] += far[idx[i] * 4 + 1 + c] / m;
  return s;
}

// 글머리표(■·▪)인가: 거의 정사각형이고, 오른쪽 바로 옆에서 글자가 시작되고, 왼쪽은 비어 있다(줄 맨 앞).
// 진짜 칠은 값(번호·이름)을 덮어 가로로 길거나, 한 글자만 덮었으면 양옆에 글자가 있다.
// 자동 찾기에서만 뺀다. 사용자가 짚은 곳은 그대로 판정한다(mark.js).
function looksLikeBullet(ctx, r, surround) {
  const s = Math.max(r.w, r.h), m = Math.min(r.w, r.h);
  if (s > 1.3 * m || s > 90) return false;
  const inkFrac = (x0, x1) => {
    let ink = 0, tot = 0;
    for (let y = r.y + Math.floor(r.h * 0.15); y < r.y + Math.ceil(r.h * 0.85); y++) for (let x = x0; x < x1; x++) {
      if (x < 0 || x >= ctx.w || y < 0 || y >= ctx.h) continue;
      tot++;
      if (cdiff(pixel(ctx, x, y), surround) >= 60) ink++;
    }
    return tot > 20 ? ink / tot : -1;
  };
  const right = inkFrac(r.x + r.w + 2, r.x + r.w + 2 + Math.round(1.5 * s));
  const left = inkFrac(r.x - 2 - Math.round(1.5 * s), r.x - 2);
  return right >= 0.04 && left < 0.01; // left가 -1이면 사진 가장자리(빈 곳)
}

function cutsTextLine(ctx, r, surround) {
  // 띠의 왼쪽·오른쪽 띠 높이만큼의 칸에 글자 잉크가 있는가(같은 글줄이 띠 밖으로 이어짐)
  const span = Math.round(Math.max(12, r.h * 1.6));
  const test = (x0, x1) => {
    let ink = 0, tot = 0;
    for (let y = r.y + Math.floor(r.h * 0.2); y < r.y + Math.ceil(r.h * 0.8); y++) for (let x = x0; x < x1; x++) {
      if (x < 0 || x >= ctx.w || y < 0 || y >= ctx.h) continue;
      tot++;
      if (cdiff(pixel(ctx, x, y), surround) >= 60) ink++;
    }
    return tot > 20 && ink / tot >= 0.04;
  };
  return test(r.x - 2 - span, r.x - 2) || test(r.x + r.w + 2, r.x + r.w + 2 + span);
}


// ───────────────────────── 흐림 ─────────────────────────
// 칸마다 '한 번 더 흐리면 사라지는 변화량'의 비율을 잰다(Crété-Roffet 흐림 지표와 같은 생각).
// 이미 흐린 곳은 더 흐려도 변화가 적다. 날카로운 글자는 크게 줄어든다.
const TILE = 16, STEP = 8;

export function blurMap(ctx) {
  const { w, h, L } = ctx;
  const Bh = boxBlur1D(L, w, h, true, 4), Bv = boxBlur1D(L, w, h, false, 4);
  const tw = Math.floor((w - TILE) / STEP) + 1, th = Math.floor((h - TILE) / STEP) + 1;
  const sharp = new Float32Array(Math.max(0, tw * th)), range = new Float32Array(Math.max(0, tw * th)), act = new Float32Array(Math.max(0, tw * th)), dir = new Float32Array(Math.max(0, tw * th));
  for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
    const x0 = tx * STEP, y0 = ty * STEP;
    let D = 0, V = 0, mn = 255, mx = 0, Dx = 0, Dy = 0;
    for (let y = y0; y < y0 + TILE; y++) for (let x = x0; x < x0 + TILE; x++) {
      const i = y * w + x;
      if (x + 1 < w) { const a = Math.abs(L[i + 1] - L[i]), b = Math.abs(Bh[i + 1] - Bh[i]); D += a; Dx += a; V += Math.max(0, a - b); }
      if (y + 1 < h) { const a = Math.abs(L[i + w] - L[i]), b = Math.abs(Bv[i + w] - Bv[i]); D += a; Dy += a; V += Math.max(0, a - b); }
      // 2x2 평균으로 잡음 줄인 최소·최대
      if ((x & 1) === 0 && (y & 1) === 0 && x + 1 < w && y + 1 < h) {
        const m = (L[i] + L[i + 1] + L[i + w] + L[i + w + 1]) / 4;
        if (m < mn) mn = m; if (m > mx) mx = m;
      }
    }
    const k = ty * tw + tx;
    sharp[k] = D > 0 ? V / D : 1;
    range[k] = mx - mn;
    act[k] = D / (2 * TILE * TILE);
    dir[k] = Math.min(Dx, Dy) / Math.max(1e-6, Math.max(Dx, Dy));
  }
  return { tw, th, sharp, range, act, dir };
}

function boxBlur1D(L, w, h, horiz, r) {
  const out = new Float32Array(L.length);
  const n = 2 * r + 1;
  if (horiz) for (let y = 0; y < h; y++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += L[y * w + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      out[y * w + x] = s / n;
      s += L[y * w + Math.min(w - 1, x + r + 1)] - L[y * w + Math.max(0, x - r)];
    }
  } else for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += L[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n;
      s += L[Math.min(h - 1, y + r + 1) * w + x] - L[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// 날카로움 = 한 번 더 흐렸을 때 줄어드는 변화량 비율. 이 사진의 날카로운 글자(ref)와 견준다.
//   대비가 뚜렷한 칸(rangeMid 이상): ref × relMax 아래면 흐림 (약한 흐림)
//   대비가 약한 칸(rangeMin 이상): absMax 아래면 흐림 (강한 흐림으로 번진 자국)
export const BLUR_PARAMS = { relMax: 0.76, absMax: 0.3, rangeMin: 14, rangeMid: 35, minTiles: 3 };

function findBlur(ctx, taken) {
  const { w, h } = ctx;
  const bm = blurMap(ctx);
  const { tw, th, sharp, range, dir } = bm;
  // 이 사진의 '날카로운 글자' 기준: 대비가 큰 칸들의 상위 날카로움
  const strong = [];
  for (let k = 0; k < sharp.length; k++) {
    if (range[k] < 60) continue;
    if (ctx.tmask) { const cx = (k % tw) * STEP + TILE / 2, cy = ((k / tw) | 0) * STEP + TILE / 2; if (!ctx.tmask[(cy | 0) * w + (cx | 0)]) continue; }
    strong.push(sharp[k]);
  }
  strong.sort((a, b) => b - a);
  const ref = strong.length >= 4 ? strong[Math.floor(strong.length * 0.4)] : 0.6;
  const thrRel = ref * BLUR_PARAMS.relMax, thrAbs = Math.min(BLUR_PARAMS.absMax, thrRel);
  const thr = thrRel;
  const isBlur = new Uint8Array(tw * th);
  for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
    const k = ty * tw + tx;
    if (range[k] < BLUR_PARAMS.rangeMin) continue;
    // 곧은 경계 하나(말풍선 테두리 등)는 한 방향 변화만 있다 → 글자가 아니므로 뺀다
    if (dir[k] < 0.3) continue;
    if (!(range[k] >= BLUR_PARAMS.rangeMid ? sharp[k] < thrRel : sharp[k] < thrAbs)) continue;
    // 이미 다른 가림으로 잡힌 곳이면 건너뜀
    const cx = tx * STEP + TILE / 2, cy = ty * STEP + TILE / 2;
    if (taken[(cy | 0) * w + (cx | 0)]) continue;
    isBlur[k] = 1;
  }
  const seen = new Uint8Array(tw * th), out = [];
  for (let k = 0; k < isBlur.length; k++) {
    if (!isBlur[k] || seen[k]) continue;
    const q = [k]; seen[k] = 1;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, cnt = 0, sSum = 0;
    while (q.length) {
      const j = q.pop(), tx = j % tw, ty = (j / tw) | 0;
      cnt++; sSum += sharp[j];
      x0 = Math.min(x0, tx); y0 = Math.min(y0, ty); x1 = Math.max(x1, tx); y1 = Math.max(y1, ty);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = tx + dx, ny = ty + dy;
        if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
        const m = ny * tw + nx;
        if (isBlur[m] && !seen[m]) { seen[m] = 1; q.push(m); }
      }
    }
    if (cnt < BLUR_PARAMS.minTiles) continue;
    let rect = { x: x0 * STEP, y: y0 * STEP, w: (x1 - x0) * STEP + TILE, h: (y1 - y0) * STEP + TILE };
    rect = tightenToContent(ctx, rect);
    // 작은 조각(말풍선 모서리의 압축 자국 등)은 빼고, 글자 두세 개 이상 덮는 크기만
    if (!rect || rect.w < 40 || rect.h < 10 || rect.w * rect.h < 900) continue;
    out.push({ kind: 'blur', rect, score: Math.min(1, (thr - sSum / cnt) / thr + 0.3), info: { sharpness: +(sSum / cnt).toFixed(3), ref: +ref.toFixed(3), tiles: cnt } });
  }
  return out;
}

function mergeAlongLine(regs) {
  // 같은 글줄 위의 조각(세로로 절반 넘게 겹치고 가로 틈이 높이의 1.5배 안)을 하나로
  let changed = true;
  regs = regs.map((r) => ({ ...r, rect: { ...r.rect } }));
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < regs.length; i++) for (let j = i + 1; j < regs.length; j++) {
      const a = regs[i].rect, b = regs[j].rect;
      const ov = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      const gap = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
      if (ov >= 0.5 * Math.min(a.h, b.h) && gap <= 1.5 * Math.max(a.h, b.h)) {
        regs[i].rect = unionRect(a, b);
        regs[i].info = { ...regs[i].info, tiles: (regs[i].info.tiles || 0) + (regs[j].info.tiles || 0) };
        regs.splice(j, 1); changed = true; break outer;
      }
    }
  }
  return regs;
}

function tightenToContent(ctx, r) {
  // 둘레 색과 다른 픽셀이 있는 범위로 줄인다
  const sur = ringColor(ctx, r, 2);
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = Math.max(0, r.y); y < Math.min(ctx.h, r.y + r.h); y++) for (let x = Math.max(0, r.x); x < Math.min(ctx.w, r.x + r.w); x++) {
    if (cdiff(pixel(ctx, x, y), sur) < 14) continue;
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// 모자이크로 찾은 자리와 같은 줄에서 가까이(상자 높이 안) 있는 단색 상자는 그 모자이크의 몇 칸일 수 있다 → 빼서 '잘 덮임'이라고 하지 않는다.
// 진짜 단색 칠이 빠지면 그 자리는 '못 찾음'이 될 뿐 경고가 사라지지는 않는다(조심하는 쪽).
// 위아래로 쌓인 경우도 같게 본다.
// 단색 칠 후보 안에 희미하게 비친 글자가 없어야 한다(짚기와 같은 기준: 넓이 1%, 둘러싸인 덩어리 1개, 가장자리에 걸친 덩어리 3개)
function faintOk(ctx, r, color) {
  const fi = faintInfo(ctx.d, ctx.w, r, color);
  if (!(fi.frac < 0.01 && fi.comps < 1 && fi.edgeComps < 3)) return false;
  const fi2 = faintInfo(ctx.d, ctx.w, r, color, 2, true); // 아주 진한 띠(짚기와 같은 두 번째 검사)
  return fi2.comps < 2 && fi2.edgeComps < 6;
}

export function dropOpaqueNearMosaic(regions) {
  const mos = regions.filter((r) => r.kind === 'mosaic');
  if (!mos.length) return regions;
  const near = (a, b) => {
    const gap = Math.max(a.h, b.h, 4);
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    const sameRow = oy >= 0.5 * Math.min(a.h, b.h) && ox >= -gap;
    const sameCol = ox >= 0.5 * Math.min(a.w, b.w) && oy >= -gap;
    return sameRow || sameCol;
  };
  return regions.filter((r) => r.kind !== 'opaque' || !mos.some((m) => near(m.rect, r.rect)));
}

function suppressOverlaps(regions) {
  const prio = { mosaic: 6, opaque: 5, highlight: 3, pen: 3, blur: 1 };
  regions.sort((a, b) => prio[b.kind] - prio[a.kind] || b.rect.w * b.rect.h - a.rect.w * a.rect.h);
  const out = [];
  for (const r of regions) {
    if (out.some((o) => (prio[o.kind] > prio[r.kind] && overlapFrac(o.rect, r.rect) > 0.5) || iouRect(o.rect, r.rect) > 0.5)) continue;
    out.push(r);
  }
  return out;
}

export const KIND_LABEL = {
  opaque: '불투명 칠', highlight: '반투명 칠·형광펜', mosaic: '모자이크', blur: '흐림', pen: '펜으로 그은 줄', unknown: '가린 곳',
};

// 시험·조정용 속 들여다보기(화면에서는 쓰지 않음)
export function _debug(img, rect) {
  const ctx = prepare(img);
  const rh = collectRuns(ctx, true), rv = collectRuns(ctx, false);
  const H = (runs) => { const out = {}; for (let b = B_MIN; b <= B_MAX; b++) { const a = new Float64Array(b); for (let r = 0; r < runs.length; r += 3) if (runOK(runs[r + 1], b)) a[runs[r] % b] += runs[r + 1]; const t = topPhases(a)[0]; if (t) out[b] = [t.p, Math.round(t.val), +t.ratio.toFixed(2)]; } return out; };
  const hh = H(rh), hv = H(rv);
  console.log('  mosaic cand (b: [phase,val,ratio]) h/v:', [4, 8, 12, 16, 24].map((b) => `${b}:${JSON.stringify(hh[b])}/${JSON.stringify(hv[b])}`).join(' '));
  const { label, comps } = flatComponents(ctx, new Uint8Array(ctx.n));
  if (rect) {
    const near = comps.filter((c) => c.area > 40 && c.rect.x < rect.x + rect.w && c.rect.x + c.rect.w > rect.x && c.rect.y < rect.y + rect.h && c.rect.y + c.rect.h > rect.y).sort((a, b) => b.area - a.area).slice(0, 8);
    for (const c of near) console.log('  comp', JSON.stringify(c.rect), 'area', c.area, 'color', c.color.map(Math.round), 'perim', c.perim, 'border', c.border, 'surround', ringColor(ctx, c.rect));
    const bm = blurMap(ctx);
    const inS = [], outS = [];
    for (let ty = 0; ty < bm.th; ty++) for (let tx = 0; tx < bm.tw; tx++) {
      const k = ty * bm.tw + tx, cx = tx * 8 + 8, cy = ty * 8 + 8;
      if (bm.range[k] < 14) continue;
      const inside = cx >= rect.x && cx < rect.x + rect.w && cy >= rect.y && cy < rect.y + rect.h;
      (inside ? inS : outS).push(+bm.sharp[k].toFixed(2) + '/' + Math.round(bm.range[k]));
    }
    console.log('  blur tiles inside:', inS.slice(0, 40).join(' '));
    console.log('  blur tiles outside(sample):', outS.filter((_, i) => i % 7 === 0).slice(0, 40).join(' '));
  }
}
export function _debugMosaic(img) {
  const ctx = prepare(img);
  const rh = collectRuns(ctx, true), rv = collectRuns(ctx, false);
  const wc = windowCandidates(ctx, rh, rv);
  const uniq = [...new Set(wc.map((c) => `${c.b}|${c.ph}|${c.pv}`))];
  console.log('  noise', ctx.noise, 'tFlat', ctx.tFlat, 'window cands', uniq.slice(0, 30).join(' '));
  const bufs = { mh: new Uint8Array(ctx.n), mv: new Uint8Array(ctx.n) };
  for (const k of uniq.slice(0, 30)) { const [b, ph, pv] = k.split('|').map(Number); const regs = mosaicRegions(ctx, rh, rv, { b, ph, pv }, bufs); if (regs.length) console.log('   ', k, regs.map((r) => JSON.stringify(r.rect) + ' ' + JSON.stringify(r.info)).join(' ')); }
}
