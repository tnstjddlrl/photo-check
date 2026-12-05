// 사용자가 짚은 네모(가린 자리) 다듬기: 네모 안의 가림 종류를 가르고, 가림에 맞춰 칸을 좁힌다.
// 짚은 네모 안에서는 가림이 가장 넓은 색이라 '사진 전체 바탕색'을 기준으로 삼는 흔적 찾기가 단색 칠을 바탕으로 착각한다.
// 그래서 단색 칠은 여기서 따로 본다: 네모 안 가장 큰 같은 색 덩어리가 네모꼴로 꽉 차 있고 둘레(종이·화면)와 색이 다르면 불투명 칠.
import { findCoverTraces } from './cover-detect.js';
import { crop, intersect, rectArea, cellEdges, faintInfo } from './image.js';

const cd = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

// 상자 바깥 고리 색(채널별 중앙값)
function ringColor(img, r, gap) {
  const v = [[], [], []];
  const push = (x, y) => { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= img.width || y >= img.height) return; const p = (y * img.width + x) * 4; v[0].push(img.data[p]); v[1].push(img.data[p + 1]); v[2].push(img.data[p + 2]); };
  const st = Math.max(1, Math.floor((r.w + r.h) / 120));
  for (let x = r.x - gap; x < r.x + r.w + gap; x += st) { push(x, r.y - gap); push(x, r.y + r.h - 1 + gap); }
  for (let y = r.y; y < r.y + r.h; y += st) { push(r.x - gap, y); push(r.x + r.w - 1 + gap, y); }
  if (!v[0].length) return null;
  return v.map((a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; });
}

// 네모 안 단색 칠·반투명 띠 찾기 → { kind: 'opaque'|'highlight', rect, color, fill, share } 또는 null
// 많은 색 셋(전체의 10% 이상)을 차례로 본다: 짚은 네모에 종이가 넓게 들어가면 가장 많은 색이 종이일 수 있어서.
export function opaqueInMark(img, rect) {
  const c = crop(img, rect);
  const W = c.width, H = c.height, n = W * H, d = c.data;
  if (n < 64) return null;
  const key = (p) => ((d[p] >> 3) << 10) | ((d[p + 1] >> 3) << 5) | (d[p + 2] >> 3);
  const hist = new Map();
  for (let i = 0; i < n; i++) { const k = key(i * 4); hist.set(k, (hist.get(k) || 0) + 1); }
  const tops = [...hist].filter(([, v]) => v >= 0.1 * n).sort((a, b) => b[1] - a[1]).slice(0, 3);
  // 많은 색 셋을 차례로: 단색 칠은 '고름 + 칼같은 가장자리'를 넘어야 한다(모자이크 한 칸·흐린 덩어리를 거르려고)
  let found = null;
  tops.forEach(([bk], idx) => {
    if (found) return;
    const s = [0, 0, 0]; let m = 0;
    for (let i = 0; i < n; i++) { const p = i * 4; if (key(p) === bk) { s[0] += d[p]; s[1] += d[p + 1]; s[2] += d[p + 2]; m++; } }
    const r = testColor(img, rect, c, s.map((x) => x / m), true);
    if (r) found = r;
  });
  return found;
}

// 밝기가 두 봉우리(칠·바탕, ±5)에 모이고, 그 사이 중간 밝기(흐린 얼룩·모자이크 칸의 이어진 값)가 3% 이하인가.
// 두 봉우리와 40 넘게 다른 값(짚은 네모에 걸친 또렷한 글자)은 중간으로 치지 않는다.
function twoTone(c) {
  const h = new Uint32Array(256), n = c.width * c.height, d = c.data;
  for (let i = 0; i < n * 4; i += 4) h[Math.round((d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000)]++;
  const near = (m) => { let s = 0; for (let v = Math.max(0, m - 5); v <= Math.min(255, m + 5); v++) s += h[v]; return s; };
  let m1 = 0; for (let v = 0; v < 256; v++) if (near(v) > near(m1)) m1 = v;
  let m2 = -1; for (let v = 0; v < 256; v++) if (Math.abs(v - m1) > 10 && (m2 < 0 || near(v) > near(m2))) m2 = v;
  let mid = 0;
  for (let v = 0; v < 256; v++) {
    const a = Math.abs(v - m1), b = m2 >= 0 ? Math.abs(v - m2) : 999;
    if (Math.min(a, b) > 5 && Math.min(a, b) <= 40) mid += h[v];
  }
  return mid / n <= 0.03;
}

// 칠 색(±22) 픽셀만 세로줄·가로줄마다 평균 밝기를 내어, 이웃 줄과 1.5 넘게 갑자기 바뀌는 곳에서 끊은 구간(4줄 이상)의 밝기 단계가 몇 가지인가
// (1.5 이상 다르면 다른 단계). 서서히 바뀌는 밝기(사진 속 조명)는 끊지 않아 한 단계다.
// 진짜 단색 칠은 1단계(안쪽만 짚음) 또는 2단계(칠 + 비슷한 색 바탕), 굵은 모자이크 칸 여럿은 3단계 이상(칸마다 밝기가 2~5씩 달라도 잡힘).
// 4차 독립 검증: 32px 칸 모자이크(칸 밝기 220·226·228)가 2 기준으로는 2단계라 1.5로 낮춤(고칠 때 본 세트 진짜 단색 칠 2건이 주황으로 바뀜).
function profileLevels(near, c) {
  const W = c.width, H = c.height, d = c.data;
  const L = (i) => { const p = i * 4; return (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000; };
  const levels = (n, m, at) => {
    const v = [];
    for (let a = 0; a < n; a++) { let s1 = 0, k = 0; for (let b = 0; b < m; b++) { const i = at(a, b); if (near[i]) { s1 += L(i); k++; } } v.push(k >= 0.5 * m ? s1 / k : null); }
    const runs = [];
    for (let a = 0; a < n;) {
      if (v[a] == null) { a++; continue; }
      let b = a + 1; while (b < n && v[b] != null && Math.abs(v[b] - v[b - 1]) < 1.5) b++;
      if (b - a >= 4) { let s1 = 0; for (let q = a; q < b; q++) s1 += v[q]; runs.push(s1 / (b - a)); }
      a = b;
    }
    runs.sort((x, y) => x - y);
    let cnt = 0, first = -99; for (const r of runs) { if (r - first >= 1.5) { cnt++; first = r; } }
    return cnt;
  };
  return Math.max(levels(W, H, (x, y) => y * W + x), levels(H, W, (y, x) => y * W + x));
}

// 단색 칠의 가장자리는 칼같이 끊긴다: 덩어리 상자 바로 바깥(1px)이 이미 둘레 색이어야 한다. 흐림은 번져서 중간 색이 나온다.
// 짚은 네모 경계에 닿은 변은 칠이 네모 밖으로 이어지는 것이라 보지 않는다.
function crispEdge(img, g, ring, mark) {
  let ok = 0, all = 0;
  const L = g.x > mark.x + 1, R = g.x + g.w < mark.x + mark.w - 1, T = g.y > mark.y + 1, B = g.y + g.h < mark.y + mark.h - 1;
  const at = (x, y) => { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= img.width || y >= img.height) return; const p = (y * img.width + x) * 4; all++; if (cd([img.data[p], img.data[p + 1], img.data[p + 2]], ring) <= 35) ok++; };
  const st = Math.max(1, Math.floor((g.w + g.h) / 80));
  for (let x = g.x; x < g.x + g.w; x += st) { if (T) at(x, g.y - 2); if (B) at(x, g.y + g.h + 1); }
  for (let y = g.y; y < g.y + g.h; y += st) { if (L) at(g.x - 2, y); if (R) at(g.x + g.w + 1, y); }
  return all >= 6 && ok / all >= 0.6;
}

// 칠 덩어리 상자 안에서 칠 색(±22)이 아닌 픽셀 가운데 상자 가장자리와 이어지지 않은 것(칠에 둘러싸인 구멍)의 비율.
// 진하게 비친 글자(불투명도 낮은 띠)를 잡는다. 칠이 바탕과 한 덩어리로 묶였을 때는 옆 글자도 구멍이 되므로 부르는 쪽에서 가린다.
function enclosedHoles(near, W, b) {
  const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, m = bw * bh;
  const hole = (x, y) => !near[(b.y0 + y) * W + b.x0 + x];
  const edge = new Uint8Array(m), st = new Int32Array(m);
  let sp = 0;
  const seed = (x, y) => { const i = y * bw + x; if (!edge[i] && hole(x, y)) { edge[i] = 1; st[sp++] = i; } };
  for (let x = 0; x < bw; x++) { seed(x, 0); seed(x, bh - 1); }
  for (let y = 0; y < bh; y++) { seed(0, y); seed(bw - 1, y); }
  while (sp) {
    const i = st[--sp], x = i % bw, y = (i / bw) | 0;
    if (x > 0) seed(x - 1, y); if (x < bw - 1) seed(x + 1, y); if (y > 0) seed(x, y - 1); if (y < bh - 1) seed(x, y + 1);
  }
  // 둘러싸인 구멍을 덩어리로 묶어, 글자 조각만 한 것(높이 4px·넓이 10px 이상)의 수도 센다(작은 글자는 넓이 비율이 작아서)
  let h = 0, comps = 0;
  const seen = edge; // 가장자리와 이어진 것은 이미 1
  for (let y0 = 0; y0 < bh; y0++) for (let x0 = 0; x0 < bw; x0++) {
    const i0 = y0 * bw + x0;
    if (seen[i0] || !hole(x0, y0)) continue;
    let a = 0, ya = y0, yb = y0;
    seen[i0] = 2; st[sp++] = i0;
    while (sp) {
      const i = st[--sp], x = i % bw, y = (i / bw) | 0; a++;
      if (y < ya) ya = y; if (y > yb) yb = y;
      const nb = (j, xx, yy) => { if (!seen[j] && hole(xx, yy)) { seen[j] = 2; st[sp++] = j; } };
      if (x > 0) nb(i - 1, x - 1, y); if (x < bw - 1) nb(i + 1, x + 1, y); if (y > 0) nb(i - bw, x, y - 1); if (y < bh - 1) nb(i + bw, x, y + 1);
    }
    h += a;
    if (yb - ya + 1 >= 4 && a >= 10) comps++;
  }
  // 가장자리에 걸린 구멍 덩어리(짚은 네모가 글자를 자름): 글자 조각만 하고 1~2변에만 닿은 것의 수
  let edgeComps = 0;
  for (let i0 = 0; i0 < m; i0++) {
    if (seen[i0] !== 1) continue;
    let a = 0, ya = bh, yb = -1, sides = 0;
    seen[i0] = 3; st[sp++] = i0;
    while (sp) {
      const i = st[--sp], x = i % bw, y = (i / bw) | 0; a++;
      if (y < ya) ya = y; if (y > yb) yb = y;
      if (x === 0) sides |= 1; if (x === bw - 1) sides |= 2; if (y === 0) sides |= 4; if (y === bh - 1) sides |= 8;
      const nb = (j) => { if (seen[j] === 1) { seen[j] = 3; st[sp++] = j; } };
      if (x > 0) nb(i - 1); if (x < bw - 1) nb(i + 1); if (y > 0) nb(i - bw); if (y < bh - 1) nb(i + bw);
    }
    // 한 변, 또는 마주 보는 두 변(위·아래, 왼쪽·오른쪽)에만 닿은 것: 둥근 모서리 칠의 귀퉁이(이웃한 두 변)는 세지 않는다
    if (yb - ya + 1 >= 4 && a >= 10 && a <= 0.25 * m && [1, 2, 4, 8, 3, 12].includes(sides)) edgeComps++;
  }
  return { frac: h / m, comps, edgeComps };
}

function testColor(img, rect, c, D, mayOpaque) {
  const W = c.width, H = c.height, n = W * H, d = c.data;
  // 그 색에 가까운 픽셀(JPEG 잡음 감안 ±22)의 가장 큰 이어진 덩어리
  const near = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const p = i * 4; if (cd([d[p], d[p + 1], d[p + 2]], D) <= 22) near[i] = 1; }
  const seen = new Uint8Array(n), stack = new Int32Array(n);
  let best = null;
  for (let i0 = 0; i0 < n; i0++) {
    if (!near[i0] || seen[i0]) continue;
    let sp = 0, area = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
    stack[sp++] = i0; seen[i0] = 1;
    while (sp) {
      const i = stack[--sp]; area++;
      const x = i % W, y = (i / W) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && near[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < W - 1 && near[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (y > 0 && near[i - W] && !seen[i - W]) { seen[i - W] = 1; stack[sp++] = i - W; }
      if (y < H - 1 && near[i + W] && !seen[i + W]) { seen[i + W] = 1; stack[sp++] = i + W; }
    }
    if (!best || area > best.area) best = { area, x0, y0, x1, y1 };
  }
  if (!best) return null;
  const bw = best.x1 - best.x0 + 1, bh = best.y1 - best.y0 + 1;
  const fill = best.area / (bw * bh);
  const share = best.area / n;
  const g = { x: rect.x + best.x0, y: rect.y + best.y0, w: bw, h: bh };
  // 덩어리 안 밝기 흔들림: 디지털 단색 칠은 JPEG 잡음 정도(표준편차 몇)뿐, 흐림은 완만한 기울기가 남는다
  let s1 = 0, s2 = 0, k = 0;
  for (let y = best.y0; y <= best.y1; y += 2) for (let x = best.x0; x <= best.x1; x += 2) {
    const i = y * W + x; if (!near[i]) continue;
    const p = i * 4, L = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000; s1 += L; s2 += L * L; k++;
  }
  const sd = k ? Math.sqrt(Math.max(0, s2 / k - (s1 / k) ** 2)) : 99;
  const flat = mayOpaque && sd <= 5;
  // 칠 안에 희미하게 비친 내용이 1% 넘게 있으면 단색 칠이 아니다 → 반투명 칠로 보고 AI가 읽어 보게 한다.
  // 칠 색이 짚은 네모 바깥(바탕)과 다르거나 바탕을 모르면(사진 전체를 짚음) 진하게 비친 글자 구멍도 본다(불투명도 낮은 띠):
  // 칠에 둘러싸인 구멍이 1% 넘거나, 글자 조각만 한 구멍이 하나라도 있으면 비친 글자다(작은 글자는 넓이 비율이 작다).
  // 고칠 때 본 시험 세트 14벌: 바탕과 다른 진짜 단색 칠 652건에 글자만 한 구멍은 0개 — out/fresh/basis-enclosed.txt
  const outside = ringColor(img, rect, 3);
  const sameAsOutside = !!outside && cd(outside, D) < 25;
  const fr = { x: best.x0, y: best.y0, w: best.x1 - best.x0 + 1, h: best.y1 - best.y0 + 1 };
  const fi = faintInfo(c.data, W, fr, D), faint = fi.frac;
  // 아주 진한 띠(97~99%)는 비친 글자가 칠과 밝기 2~5만 달라 위 검사(5 넘게)에 안 걸린다 → 2 넘게 다른 덩어리를 한 번 더 센다.
  // 가는 줄은 길쭉한 것(12px 넘게)만 JPEG 줄로 보고 뺀다(작은 숫자의 획은 가늘다). 진짜 단색 칠과 JPEG 잡음 때문에 기준은 덩어리 2개·가장자리 6개.
  // 고칠 때 본 세트 14벌의 진짜 단색 칠 1,530건 중 걸린 것 2건(반실제 JPEG) — out/fresh/basis-faint-low.txt
  const fi2 = faintInfo(c.data, W, fr, D, 2, true);
  fi.comps2 = fi2.comps; fi.edgeComps2 = fi2.edgeComps;
  const eh = enclosedHoles(near, W, best);
  const text = eh.frac >= 0.01 || eh.comps >= 1;
  const holes = Math.max(faint, sameAsOutside ? 0 : eh.frac);
  // 아주 진한 띠(92% 넘게)는 비친 글자가 칠 색 ±22 안에 들어 구멍으로 안 잡힌다 → 희미한 글자 덩어리를 센다:
  // 둘러싸인 것 1개 이상(칠 속 구멍과 같은 기준), 또는 가장자리 1~2변에 걸친 것 3개 이상(띠가 글자 위아래에 딱 맞거나 네모가 글자보다 얇을 때. 번호는 여러 자리라서).
  const faintText = faint >= 0.01 || fi.comps >= 1 || fi.edgeComps >= 3 || fi2.comps >= 2 || fi2.edgeComps >= 6;
  if ((faintText || (!sameAsOutside && text)) && (share >= 0.9 || fill >= 0.9)) return { kind: 'highlight', rect: g, color: D, fill, share, holes };
  // 네모 전체가 거의 한 색이면(가림 안쪽만 짚었거나, 바탕과 비슷한 색으로 칠함: 흰 종이에 흰 칠, 다크 모드에 검은 칠)
  // → 밝기가 딱 두 값(칠·바탕) 둘레에만 모여 있어야 단색 칠. 흐린 얼룩·모자이크는 중간 밝기가 이어진다.
  // 네모 전체가 한 덩어리(share ≥ 0.9)면 칠과 바탕이 섞여 있어(바탕과 비슷한 색의 칠) 칠 가장자리도 계단으로 세어진다 → 여기서는 두 봉우리 검사만.
  // 모자이크 칸은 밝기가 여러 값이라 두 봉우리 검사에서 걸린다.
  // 칠 색이 바탕과 같으면(칠이 안 보임) 네모 안의 또렷한 글자가 '칠 옆 글자'인지 '거의 투명한 칠 밑 글자'인지 색으로 못 가른다
  //  → visible(또렷한 글자 몫)을 적어 두고, 판정(check.js)에서 AI가 숫자를 읽었거나 엔진이 없으면 초록을 주지 않는다
  if (share >= 0.9) {
    if (!(mayOpaque && twoTone(c))) return null;
    if (profileLevels(near, c) >= 3) return null; // 밝기 단계가 셋 이상: 굵은 모자이크 칸 여럿
    // 칠이 짚은 네모 밖까지 이어지면(형광펜 안쪽만 짚음) 네모가 자른 글자 조각은 둘러싸이지 않는다 → 가장자리에 걸린 글자 조각 3개 이상도 본다(4차 독립 검증)
    const visible = sameAsOutside && (text || eh.edgeComps >= 3);
    return { kind: 'opaque', rect: g, color: D, fill, share, holes, visible, eh, fi, cells: cellEdges(img.data, img.width, g), outDiff: outside ? cd(outside, D) : -1 };
  }
  // 칠 덩어리가 따로 잡혔으면: 그 안에 모자이크 칸 경계선이 있으면(칸이 글자 줄보다 큰 굵은 모자이크) 단색 칠이 아니다
  const edges = cellEdges(img.data, img.width, g);
  if (share < 0.2 || bw < 8 || bh < 6) return null;
  const ring = ringColor(img, g, 3);
  if (ring && cd(ring, D) < 40) return null; // 둘레(종이·화면)와 같은 색이면 가림이 아니라 바탕
  // 덩어리가 네모꼴로 꽉 차고 고르며 가장자리가 칼같으면 단색 칠. 글자가 비쳐 구멍이 많으면 반투명 칠·형광펜(색이 있고 밝은 띠)
  // 그 단색이 짚은 네모 바깥 바탕색과 같으면 칠이 아니라 바탕이다(넓게 짚었을 때 말풍선 사이 검은 바탕을 칠로 보지 않게)
  if (fill >= 0.9) return flat && edges === 0 && ring && crispEdge(img, g, ring, rect) && !sameAsOutside ? { kind: 'opaque', rect: g, color: D, fill, share, holes, eh, fi, cells: edges, outDiff: outside ? cd(outside, D) : -1 } : null;
  const sat = Math.max(...D) - Math.min(...D), lum = (D[0] * 299 + D[1] * 587 + D[2] * 114) / 1000;
  if (fill >= 0.45 && sat >= 40 && lum >= 90) return { kind: 'highlight', rect: g, color: D, fill, share };
  return null;
}

// 짚은 네모 → 가림 흔적 { kind, rect, info, snapped, mark }
export function snapMark(img, rect) {
  const t = snapOnce(img, rect);
  // 짚은 네모가 거의 전부(98%) 칠 색이면(칠 안쪽만, 또는 글자 줄보다 얇게 짚음) 칠의 가장자리를 못 봐서 굵은 모자이크 칸을 단색 칠로 볼 수 있다.
  // → 네모를 넓혀(네모 높이의 0.5·1·2배) 다시 보고, 처음 짚은 곳과 겹치는 모자이크·펜·흐림이 보이면 그것으로 한다.
  //   넓혀서 형광펜·모름이 나온 것은 쓰지 않는다(흰 종이에 흰 칠처럼 바탕과 같은 색 칠이 옆 글자 줄을 끌어들여 생김).
  if (t.kind !== 'opaque' || !(t.info.share >= 0.98)) return t;
  const s = Math.min(rect.w, rect.h);
  for (const k of [0.5, 1, 2]) {
    const p = Math.max(4, Math.round(k * s));
    const R = { x: Math.max(0, rect.x - p), y: Math.max(0, rect.y - p) };
    R.w = Math.min(img.width, rect.x + rect.w + p) - R.x; R.h = Math.min(img.height, rect.y + rect.h + p) - R.y;
    const t2 = snapOnce(img, R);
    if ((t2.kind === 'mosaic' || t2.kind === 'pen' || t2.kind === 'blur') && rectArea(intersect(t2.rect, rect)) >= 0.5 * rectArea(rect)) return { ...t2, mark: rect, info: { ...t2.info, widened: k } };
  }
  return t;
}

function snapOnce(img, rect) {
  const pad = Math.round(Math.max(6, 0.15 * Math.min(rect.w, rect.h)));
  const area = { x: Math.max(0, rect.x - pad), y: Math.max(0, rect.y - pad) };
  area.w = Math.min(img.width, rect.x + rect.w + pad) - area.x; area.h = Math.min(img.height, rect.y + rect.h + pad) - area.y;
  const part = crop(img, area);
  const cands = [];
  for (const r of findCoverTraces(part).regions) {
    const g = { x: r.rect.x + part.offset.x, y: r.rect.y + part.offset.y, w: r.rect.w, h: r.rect.h };
    const inA = rectArea(intersect(g, rect));
    // 흔적 대부분이 짚은 네모 안에 있고, 짚은 네모의 작지 않은 부분을 차지해야 한다
    if (inA < 0.6 * rectArea(g) || inA < 0.12 * rectArea(rect)) continue;
    cands.push({ ...r, rect: g, inA });
  }
  // 모자이크·반투명 칠·펜이 보이면 그것을 먼저(큰 모자이크 칸 하나를 단색 칠로 착각하지 않게)
  const strong = cands.filter((r) => r.kind === 'mosaic' || r.kind === 'highlight' || r.kind === 'pen').sort((a, b) => b.inA - a.inA)[0];
  if (strong) return { ...strong, snapped: true, mark: rect };
  // 단색 칠·반투명 띠는 짚은 곳 전용 판정으로(네모 안에서는 가림 색이 가장 넓어 흔적 찾기가 바탕으로 착각한다)
  const op = opaqueInMark(img, rect);
  if (op) return { kind: op.kind, rect: op.rect, info: { color: op.color, fill: +op.fill.toFixed(2), holes: +(op.holes ?? 0).toFixed(3), visible: !!op.visible, ehFrac: op.eh ? +op.eh.frac.toFixed(4) : null, ehComps: op.eh?.comps ?? null, outDiff: op.outDiff ?? null, share: +(op.share ?? 0).toFixed(2), fComps: op.fi?.comps ?? null, fEdge: op.fi?.edgeComps ?? null, fC2: op.fi?.comps2 ?? null, fE2: op.fi?.edgeComps2 ?? null, cells: op.cells ?? null }, snapped: true, mark: rect };
  const blur = cands.filter((r) => r.kind === 'blur').sort((a, b) => b.inA - a.inA)[0];
  if (blur) return { ...blur, snapped: true, mark: rect };
  return { kind: 'unknown', rect, info: {}, snapped: false, mark: rect };
}
