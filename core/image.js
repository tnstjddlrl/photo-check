// 그림 다루기 도구(순수 JS). 브라우저(canvas의 ImageData)와 node 시험에서 똑같이 쓴다.
// 그림 = { width, height, data: Uint8ClampedArray(RGBA) }. 회색 그림 = { width, height, data: Float32Array(0~255) }.

export function makeImage(width, height, rgba = [255, 255, 255, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0]; data[i + 1] = rgba[1]; data[i + 2] = rgba[2]; data[i + 3] = rgba[3] ?? 255;
  }
  return { width, height, data };
}

export function cloneImage(img) {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

export function toGray(img) {
  const { width, height, data } = img;
  const g = new Float32Array(width * height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (299 * data[i] + 587 * data[i + 1] + 114 * data[i + 2]) / 1000;
  return { width, height, data: g };
}

export function clampRect(r, w, h) {
  const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(w, Math.ceil(r.x + r.w)), y1 = Math.min(h, Math.ceil(r.y + r.h));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

export function expandRect(r, px, py = px) {
  return { x: r.x - px, y: r.y - py, w: r.w + 2 * px, h: r.h + 2 * py };
}

export function rectArea(r) { return Math.max(0, r.w) * Math.max(0, r.h); }

export function intersect(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

export function union(a, b) {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function iou(a, b) {
  const i = rectArea(intersect(a, b));
  const u = rectArea(a) + rectArea(b) - i;
  return u > 0 ? i / u : 0;
}

export function crop(img, rect) {
  const r = clampRect(rect, img.width, img.height);
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const s = ((r.y + y) * img.width + r.x) * 4;
    out.set(img.data.subarray(s, s + r.w * 4), y * r.w * 4);
  }
  return { width: r.w, height: r.h, data: out, offset: { x: r.x, y: r.y } };
}

export function cropGray(g, rect) {
  const r = clampRect(rect, g.width, g.height);
  const out = new Float32Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) out.set(g.data.subarray((r.y + y) * g.width + r.x, (r.y + y) * g.width + r.x + r.w), y * r.w);
  return { width: r.w, height: r.h, data: out };
}

// 칸 완전히 덮기(불투명 칠). 고친 사진은 새로 그린 픽셀이라 원래 글자가 남지 않는다.
export function fillRect(img, rect, rgba = [0, 0, 0, 255]) {
  const r = clampRect(rect, img.width, img.height);
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = rgba[0]; img.data[i + 1] = rgba[1]; img.data[i + 2] = rgba[2]; img.data[i + 3] = 255;
    }
  }
  return img;
}

// 회색 그림 크기 바꾸기(쌍선형). AI로 화질을 '복원'하지 않는다: 단순 보간만 한다.
export function resizeGray(g, nw, nh) {
  nw = Math.max(1, Math.round(nw)); nh = Math.max(1, Math.round(nh));
  const out = new Float32Array(nw * nh);
  const sx = g.width / nw, sy = g.height / nh;
  for (let y = 0; y < nh; y++) {
    const fy = Math.min(g.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(g.height - 1, y0 + 1), wy = fy - y0;
    for (let x = 0; x < nw; x++) {
      const fx = Math.min(g.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(g.width - 1, x0 + 1), wx = fx - x0;
      const a = g.data[y0 * g.width + x0], b = g.data[y0 * g.width + x1];
      const c = g.data[y1 * g.width + x0], d = g.data[y1 * g.width + x1];
      out[y * nw + x] = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
    }
  }
  return { width: nw, height: nh, data: out };
}

// 회색 그림 넓이 평균으로 줄이기(크게 줄일 때 쓰는 것)
export function downscaleGray(g, f) {
  const nw = Math.floor(g.width / f), nh = Math.floor(g.height / f);
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    let s = 0;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += g.data[(y * f + dy) * g.width + x * f + dx];
    out[y * nw + x] = s / (f * f);
  }
  return { width: nw, height: nh, data: out };
}

export function downscaleImage(img, f) {
  const nw = Math.floor(img.width / f), nh = Math.floor(img.height / f);
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += img.data[((y * f + dy) * img.width + x * f + dx) * 4 + c];
      out[(y * nw + x) * 4 + c] = s / (f * f);
    }
  }
  return { width: nw, height: nh, data: out };
}

// 1차원 가우스 흐림(가로·세로 나눠서). 시험용 그림 만들기와 '흐림 정도 재기'에 쓴다.
export function gaussianBlurGray(g, sigma) {
  if (sigma <= 0) return { width: g.width, height: g.height, data: new Float32Array(g.data) };
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const { width: w, height: h } = g;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0;
    for (let i = -r; i <= r; i++) a += k[i + r] * g.data[y * w + Math.min(w - 1, Math.max(0, x + i))];
    tmp[y * w + x] = a;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0;
    for (let i = -r; i <= r; i++) a += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    out[y * w + x] = a;
  }
  return { width: w, height: h, data: out };
}

export function percentile(arr, p) {
  // 0~255 값의 백분위(히스토그램으로, 정렬 없이)
  const hist = new Uint32Array(256);
  for (let i = 0; i < arr.length; i++) hist[Math.max(0, Math.min(255, arr[i] | 0))]++;
  const target = p * arr.length;
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) return v; }
  return 255;
}

export function stretchGray(g, lo = 0.02, hi = 0.98) {
  const a = percentile(g.data, lo), b = percentile(g.data, hi);
  const out = new Float32Array(g.data.length);
  const span = Math.max(1, b - a);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, ((g.data[i] - a) / span) * 255));
  return { width: g.width, height: g.height, data: out };
}

export function otsu(g) {
  const hist = new Float64Array(256);
  for (let i = 0; i < g.data.length; i++) hist[Math.max(0, Math.min(255, g.data[i] | 0))]++;
  const n = g.data.length;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

export function grayToImage(g) {
  const img = { width: g.width, height: g.height, data: new Uint8ClampedArray(g.width * g.height * 4) };
  for (let i = 0; i < g.data.length; i++) {
    const v = g.data[i];
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  return img;
}

// 단색 칠 안에 모자이크 칸 경계가 있는가: 고른 면 두 개가 곧은 선으로 맞닿은 곳(세로선·가로선)의 수.
// 단색 칠은 0이다. 모자이크는 칸 경계마다 밝기가 뚝 바뀌고 양쪽이 고르다 — 칸이 글자 줄보다 커서 고른 색 상자처럼 보여도
// (처음 보는 반실제 세트 comp-s404 mosaic-24-001: 칸 밝기 189~202) 경계선이 남는다.
// JPEG 번짐은 경계 양쪽이 고르지 않아(물결) 세지 않는다. 상자 가장자리 3px은 보지 않는다.
// 경계 = 같은 x(또는 y)에서 [왼쪽 3px 평균]과 [오른쪽 3px 평균]이 4 이상 다르고 양쪽 3px 안이 각각 고른(차이 4 이하) 줄이
//        상자 높이(너비)의 1/4 이상, 6줄 이상 이어짐.
export function cellEdges(data, width, r) {
  const L = (x, y) => { const p = (y * width + x) * 4; return (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000; };
  const side = (vals) => { let mn = 1e9, mx = -1e9, s = 0; for (const v of vals) { if (v < mn) mn = v; if (v > mx) mx = v; s += v; } return { flat: mx - mn <= 4, mean: s / vals.length }; };
  const m = 3;
  let n = 0;
  // 세로 경계: x 사이(x-1 | x+2)에서 줄마다 판단
  const needV = Math.max(6, Math.ceil((r.h - 2 * m) / 4));
  for (let x = r.x + m + 3; x + 4 < r.x + r.w - m; x++) {
    let run = 0, best = 0;
    for (let y = r.y + m; y < r.y + r.h - m; y++) {
      const a = side([L(x - 3, y), L(x - 2, y), L(x - 1, y)]), b = side([L(x + 2, y), L(x + 3, y), L(x + 4, y)]);
      if (a.flat && b.flat && Math.abs(a.mean - b.mean) >= 4) { run++; if (run > best) best = run; } else run = 0;
    }
    if (best >= needV) { n++; x += 4; }
  }
  const needH = Math.max(6, Math.ceil((r.w - 2 * m) / 4));
  for (let y = r.y + m + 3; y + 4 < r.y + r.h - m; y++) {
    let run = 0, best = 0;
    for (let x = r.x + m; x < r.x + r.w - m; x++) {
      const a = side([L(x, y - 3), L(x, y - 2), L(x, y - 1)]), b = side([L(x, y + 2), L(x, y + 3), L(x, y + 4)]);
      if (a.flat && b.flat && Math.abs(a.mean - b.mean) >= 4) { run++; if (run > best) best = run; } else run = 0;
    }
    if (best >= needH) { n++; y += 4; }
  }
  return n;
}

// 칠 속 '희미한 내용'의 비율(상자 넓이에 대한): 칠 색 D와 밝기가 5 넘게 다른 픽셀 덩어리 가운데
//   (가) 상자 가장자리에 닿지 않고(칠에 둘러싸임) (나) 가장 진한 곳도 칠 색과 밝기 70 이하로만 다르며
//   (다) 6픽셀 이상이고 상자 넓이의 1/4 이하인 것.
// 진한 반투명 칠·형광펜 밑으로 비친 글자가 여기에 걸린다(s202 hl-heavy-021: 회색 띠 밑 숫자가 눈에 보이는데 단색 칠로 봄,
// 독립 검증: 불투명도 92~97% 띠를 안쪽만 짚으면 단색 칠로 봄, 엔진 없는 자동 점검이 불투명도 90% 형광펜을 단색 칠로 봄).
// 바탕 위의 보통 글자는 진해서(70 넘게) 세지 않는다 — 단색 칠 옆 글자를 같이 짚어도 단색 칠로 남게.
// 칠과 바탕 색이 비슷해 한 덩어리로 묶였을 때 남는 넓은 쪽(칠 또는 바탕)은 (다)에서 빠진다.
// 둥근 모서리·JPEG 가장자리 번짐은 상자 가장자리와 이어져 있어 세지 않는다. 대비는 밝기로 잰다(JPEG은 색 번짐이 더 큼).
export function faintContent(data, width, r, D) {
  return faintInfo(data, width, r, D).frac;
}

// faintContent와 같은 셈 + 글자 조각만 한 덩어리(높이 4px·넓이 10px 이상, 대비 70 이하) 수:
//  comps = 둘러싸인 것, edgeComps = 상자 가장자리 1~2변에만 닿은 것(짚은 네모가 글자보다 얇거나 띠가 글자 위아래에 딱 맞을 때 글자가 가장자리에 닿음)
//  가장자리 3변 이상에 닿는 것은 바탕 띠(넓게 짚어 들어온 종이)로 보고 세지 않는다
//  LO: 칠 색과 이만큼 넘게 다른 픽셀만 본다(기본 5). longStripe: 대비 12 아래인 것 중 폭 3px 이하이고 12px 넘게 긴 줄만 JPEG 줄로 뺀다
//  (기본은 대비 12 아래이면 폭 4px 이상인 덩어리만 셈 — 낮은 대비의 작은 숫자 획은 가늘어서 두 번째 검사에서는 longStripe를 쓴다)
export function faintInfo(data, width, r, D, LO = 5, longStripe = false) {
  const bw = r.w, bh = r.h, m = bw * bh;
  if (m <= 0) return { frac: 0, comps: 0, edgeComps: 0 };
  const lum = (a, b, c) => (a * 299 + b * 587 + c * 114) / 1000, LD = lum(D[0], D[1], D[2]);
  const con = new Uint8Array(m);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const p = ((r.y + y) * width + r.x + x) * 4; con[y * bw + x] = Math.min(255, Math.round(Math.abs(lum(data[p], data[p + 1], data[p + 2]) - LD))); }
  const seen = new Uint8Array(m), st = new Int32Array(m);
  let faint = 0, comps = 0, edgeComps = 0;
  for (let i0 = 0; i0 < m; i0++) {
    if (seen[i0] || con[i0] <= LO) continue;
    let sp = 0, area = 0, mx = 0, edge = false, sides = 0, y0 = bh, y1 = -1, x0 = bw, x1 = -1;
    st[sp++] = i0; seen[i0] = 1;
    while (sp) {
      const i = st[--sp], x = i % bw, y = (i / bw) | 0;
      area++; if (con[i] > mx) mx = con[i];
      if (y < y0) y0 = y; if (y > y1) y1 = y; if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (x === 0) sides |= 1; if (x === bw - 1) sides |= 2; if (y === 0) sides |= 4; if (y === bh - 1) sides |= 8;
      if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1) edge = true;
      if (x > 0 && !seen[i - 1] && con[i - 1] > LO) { seen[i - 1] = 1; st[sp++] = i - 1; }
      if (x < bw - 1 && !seen[i + 1] && con[i + 1] > LO) { seen[i + 1] = 1; st[sp++] = i + 1; }
      if (y > 0 && !seen[i - bw] && con[i - bw] > LO) { seen[i - bw] = 1; st[sp++] = i - bw; }
      if (y < bh - 1 && !seen[i + bw] && con[i + bw] > LO) { seen[i + bw] = 1; st[sp++] = i + bw; }
    }
    if (!edge && mx <= 70 && area >= 6 && area <= 0.25 * m) faint += area;
    // JPEG 블록 경계의 가는 세로·가로 줄(폭 1~3px, 대비 10 안팎)은 글자로 세지 않는다: 대비 12 이상이거나, 폭 4px 이상이고 6배 넘게 길쭉하지 않은 것만
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const stripe = longStripe ? (mx < 12 && Math.min(cw, ch) <= 3 && Math.max(cw, ch) >= 12) : !(mx >= 12 || (Math.min(cw, ch) >= 4 && Math.max(cw, ch) <= 6 * Math.min(cw, ch)));
    const textSized = mx <= 70 && area >= 10 && ch >= 4 && area <= 0.25 * m && !stripe;
    const nSides = (sides & 1) + ((sides >> 1) & 1) + ((sides >> 2) & 1) + ((sides >> 3) & 1);
    if (textSized && !edge) comps++;
    else if (textSized && nSides <= 2) edgeComps++;
  }
  return { frac: faint / m, comps, edgeComps };
}
