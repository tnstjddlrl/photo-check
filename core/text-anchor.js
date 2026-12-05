// 글자 기준 거르기: 가림은 '글자를 가린 것'이므로, 글자 줄 곁에 있는 가림 흔적만 남긴다.
// 실제 사진(인물·풍경·방 안)에서는 초점이 나간 배경·피부·하늘이 '흐림·반투명 칠'처럼 보여 헛경고가 쏟아졌다(승인 #51 시험).
// 사진 전체 글자 인식(Tesseract)이 찾은 '믿을 만한 글자 줄'을 기준으로, 같은 줄 옆이나 바로 위·아래에 있는 흔적만 남긴다.
//
// 글자 줄 = 인식 엔진의 줄(line) 가운데 '확실한 글자'가 ANCHOR.minStrong자 이상인 것
//   확실한 글자: 확신도 ANCHOR.strongConf 이상인 낱말 속 한글·영문·숫자. 한국어는 음절마다 낱말로 쪼개져 나오므로(예(93) 시(93)) 줄 단위로 센다.
//   실제 사진의 무늬에서 나온 헛글자는 확신도가 낮고(50~85) 띄엄띄엄이라 3자를 못 채운다(#51 사진 6장: 확실한 글자 줄 0).
// 흔적이 붙었다고 보는 경우(줄 높이 hL 기준):
//   같은 줄: 세로로 min(높이)의 ANCHOR.rowOverlap 이상 겹치고, 가로 틈이 hL × ANCHOR.rowGap 이하
//   위·아래 줄: 가로로 겹치고, 세로 틈이 hL × ANCHOR.stackGap 이하
//   크기: 흔적 높이가 hL × ANCHOR.minH ~ ANCHOR.maxH(글자 몇 줄을 덮는 크기). 너무 큰 흐린 덩어리(배경)는 뺀다.
export const ANCHOR = { strongConf: 80, minStrong: 3, wordConf: 45, rowOverlap: 0.4, rowGap: 4, stackGap: 2.5, maxH: 8, minH: 0.35, penTextFrac: 0.5, surface: 45 };

const MEANINGFUL = /[0-9A-Za-z가-힣]/g;

export function textLinesFrom(ocrLines, scale, imgH) {
  const out = [];
  for (const line of ocrLines || []) {
    const words = [];
    for (const w of line.words || []) {
      const chars = (w.text.match(MEANINGFUL) || []).length;
      const h = (w.bbox.y1 - w.bbox.y0) / scale;
      if (!chars || w.confidence < ANCHOR.wordConf || h < 6 || h > imgH / 6) continue;
      words.push({ chars, conf: w.confidence, x0: w.bbox.x0 / scale, y0: w.bbox.y0 / scale, x1: w.bbox.x1 / scale, y1: w.bbox.y1 / scale, h });
    }
    const strong = words.filter((w) => w.conf >= ANCHOR.strongConf);
    if (strong.reduce((a, w) => a + w.chars, 0) < ANCHOR.minStrong) continue;
    // 줄 높이 = 확실한 낱말 높이 중앙값, 크게 튀는 낱말은 줄 상자에서 뺀다
    const hs = strong.map((w) => w.h).sort((a, b) => a - b);
    const hL = hs[hs.length >> 1];
    const ws = words.filter((w) => w.h >= 0.5 * hL && w.h <= 2 * hL);
    out.push({
      x0: Math.min(...ws.map((w) => w.x0)), y0: Math.min(...ws.map((w) => w.y0)),
      x1: Math.max(...ws.map((w) => w.x1)), y1: Math.max(...ws.map((w) => w.y1)),
      h: hL, words: ws.length,
      strong: strong.map(({ x0, y0, x1, y1 }) => ({ x0, y0, x1, y1 })),
    });
  }
  return out;
}

// 가림 방식마다 '글자를 가린 모양'이 다르다(줄 높이 hL 배수):
//   highlight·pen: 한 줄 위를 지나간다 → 높이 ≤ 2.5·hL(형광펜 띠), ≤ 3·hL(펜 줄). 가린 줄은 글자 인식이 통째로 빼먹기 쉬워(이름표까지) 위·아래 줄에 붙어도 된다
//   blur·mosaic: 한 줄~몇 줄(말풍선 통째로) → 같은 줄이면 ≤ 4·hL, 위·아래 줄이면 ≤ maxH·hL
//   opaque: 몇 줄을 통째로 칠할 수 있다 → ≤ maxH·hL
//   pen은 가구 테두리·화면 테두리 같은 곧은 모서리와 헷갈린다(#51 t1) → 글자 칸 안에 있어야 함: 같은 줄이면 틈 ≤ 1.5·hL,
//     위·아래 줄이면 가로로 펜 폭의 절반 이상 겹침, 높이 ≥ 0.5·hL(지그재그 펜은 글자 높이를 거의 덮는다)
const KIND_LIMIT = { highlight: { row: 2.5, stack: 2.5 }, pen: { row: 3, stack: 3, minH: 0.5, rowGap: 1.5, stackOv: 0.5 }, blur: { row: 4, stack: ANCHOR.maxH }, mosaic: { row: 4, stack: ANCHOR.maxH }, opaque: { row: ANCHOR.maxH, stack: ANCHOR.maxH } };

export function anchoredTo(rect, lines, kind = 'blur') {
  const lim = KIND_LIMIT[kind] || KIND_LIMIT.blur;
  const rx0 = rect.x, ry0 = rect.y, rx1 = rect.x + rect.w, ry1 = rect.y + rect.h;
  for (const L of lines) {
    const hL = L.h;
    if (rect.h < (lim.minH ?? ANCHOR.minH) * hL) continue;
    const vOv = Math.min(ry1, L.y1) - Math.max(ry0, L.y0);
    const hGap = Math.max(rx0, L.x0) - Math.min(rx1, L.x1); // 음수면 가로로 겹침
    if (rect.h <= lim.row * hL && vOv >= ANCHOR.rowOverlap * Math.min(rect.h, L.y1 - L.y0) && hGap <= (lim.rowGap ?? ANCHOR.rowGap) * hL) return { line: L, how: 'row' };
    if (!lim.stack || rect.h > lim.stack * hL) continue;
    const hOv = Math.min(rx1, L.x1) - Math.max(rx0, L.x0);
    const vGap = Math.max(ry0, L.y0) - Math.min(ry1, L.y1);
    if (hOv > (lim.stackOv ?? 0) * rect.w && vGap <= ANCHOR.stackGap * hL) return { line: L, how: 'stack' };
  }
  return null;
}

// 흔적 상자 가운데 '확실한 글자'로 읽힌 낱말이 차지하는 비율
export function strongTextFrac(rect, lines) {
  let s = 0;
  for (const L of lines) for (const w of L.strong || []) {
    const ix = Math.min(rect.x + rect.w, w.x1) - Math.max(rect.x, w.x0), iy = Math.min(rect.y + rect.h, w.y1) - Math.max(rect.y, w.y0);
    if (ix > 0 && iy > 0) s += ix * iy;
  }
  return s / Math.max(1, rect.w * rect.h);
}

// 상자 바로 바깥 고리의 색(채널별 중앙값)
function ringMedian(img, r, gap) {
  const v = [[], [], []];
  const push = (x, y) => { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= img.width || y >= img.height) return; const p = (y * img.width + x) * 4; v[0].push(img.data[p]); v[1].push(img.data[p + 1]); v[2].push(img.data[p + 2]); };
  const st = Math.max(1, Math.floor((r.w + r.h) / 80));
  for (let x = r.x - gap; x < r.x + r.w + gap; x += st) { push(x, r.y - gap); push(x, r.y + r.h - 1 + gap); }
  for (let y = r.y; y < r.y + r.h; y += st) { push(r.x - gap, y); push(r.x + r.w - 1 + gap, y); }
  if (!v[0].length) return null;
  return v.map((a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; });
}
const cdiff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

// 흔적들을 글자 줄로 거른다. 남긴 것과 뺀 것을 함께 돌려준다(시험·설명용).
// 펜 줄로 본 흔적이 사실 굵은 글자 자체인 경우(색 바탕 위 흰 글씨 등)는 사진 전체 읽기가 그 자리를 확실한 글자로 읽는다 → 뺀다.
// 같은 바탕: 가림은 글자와 같은 종이·화면 위에 있다. 흔적 둘레 색이 붙은 글자 줄의 둘레 색과 ANCHOR.surface 넘게 다르면
//   (라벨 옆 사진 배경 등) 뺀다. img를 안 주면 이 확인은 건너뛴다.
export function anchorTraces(regions, lines, img = null) {
  const kept = [], dropped = [];
  const lineBg = new Map();
  for (const r of regions) {
    if (r.kind === 'pen' && strongTextFrac(r.rect, lines) >= ANCHOR.penTextFrac) { dropped.push({ ...r, why: 'text' }); continue; }
    const a = anchoredTo(r.rect, lines, r.kind);
    if (!a) { dropped.push(r); continue; }
    if (img) {
      const L = a.line;
      if (!lineBg.has(L)) lineBg.set(L, ringMedian(img, { x: L.x0, y: L.y0, w: L.x1 - L.x0, h: L.y1 - L.y0 }, Math.max(2, Math.round(0.3 * L.h))));
      const lb = lineBg.get(L), rb = ringMedian(img, r.rect, 3);
      if (lb && rb && cdiff(lb, rb) > ANCHOR.surface) { dropped.push({ ...r, why: 'surface' }); continue; }
    }
    kept.push({ ...r, anchor: a.how });
  }
  return { kept, dropped };
}

// 글자 덩어리(가까운 글자 줄끼리 묶음) → 가림을 찾을 '글자 자리' 상자들.
// 가림 흔적 찾기는 바탕색·글자색·선명한 글자 기준·모자이크 격자 투표를 그림 전체로 잰다. 실제 사진 위 라벨·캡처에서는
// 사진의 색·흐림이 이 기준을 흔들어 진짜 가림을 놓치고(반실제 120장: 흐림 약함 5/10, 모자이크 4px 1/10만 찾음) 글자 자체를 '펜'으로 잘못 봤다.
// 그래서 글자 덩어리 둘레만 잘라 그 안에서 찾는다. 사진의 나머지(얼굴·하늘·배경)는 아예 보지 않는다.
//   묶기: 세로 틈 ≤ 3·h이고 가로로 겹치거나 틈 ≤ 4·h인 줄끼리
//   상자: 덩어리 둘레 + 좌우 6·h, 위아래 2.5·h(가린 줄은 글자 인식에 안 잡히므로 옆·아래로 넉넉히). 겹치는 상자는 합친다.
export function textRegions(lines, w, h) {
  if (!lines.length) return [];
  const n = lines.length, parent = lines.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = lines[i], b = lines[j], hh = Math.max(a.h, b.h);
    const vGap = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
    const hGap = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
    if (vGap <= 3 * hh && hGap <= 4 * hh) parent[find(i)] = find(j);
  }
  const groups = new Map();
  lines.forEach((L, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(L); });
  let boxes = [...groups.values()].map((ls) => {
    const hh = Math.max(...ls.map((L) => L.h));
    const x0 = Math.max(0, Math.min(...ls.map((L) => L.x0)) - 6 * hh), y0 = Math.max(0, Math.min(...ls.map((L) => L.y0)) - 2.5 * hh);
    const x1 = Math.min(w, Math.max(...ls.map((L) => L.x1)) + 6 * hh), y1 = Math.min(h, Math.max(...ls.map((L) => L.y1)) + 2.5 * hh);
    return { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0) };
  });
  // 겹치는 상자 합치기(같은 곳을 두 번 보지 않게)
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
        boxes[i] = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
        boxes.splice(j, 1); changed = true; break outer;
      }
    }
  }
  return boxes;
}
