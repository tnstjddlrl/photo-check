// 글자 인식 전에 칸을 '읽기 좋게' 바꾸는 단순 필터(대비 높이기·색 띠 빼기·선명하게·격자 풀기).
// AI로 화질을 키워 '복원'해 보여 주지 않는다. 이 그림은 화면에 내보내지 않고 글자 인식 엔진에만 넣는다.
import { crop, toGray, stretchGray, resizeGray, gaussianBlurGray, otsu, expandRect, clampRect } from './image.js';

function cd(a, b) { return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])); }

function dominantColor(c) {
  const hist = new Map();
  for (let i = 0; i < c.data.length; i += 4) {
    const k = ((c.data[i] >> 4) << 8) | ((c.data[i + 1] >> 4) << 4) | (c.data[i + 2] >> 4);
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  let best = 0, bk = 0;
  for (const [k, v] of hist) if (v > best) { best = v; bk = k; }
  // 그 칸에 든 픽셀들의 실제 평균
  const s = [0, 0, 0]; let n = 0;
  for (let i = 0; i < c.data.length; i += 4) {
    const k = ((c.data[i] >> 4) << 8) | ((c.data[i + 1] >> 4) << 4) | (c.data[i + 2] >> 4);
    if (k === bk) { s[0] += c.data[i]; s[1] += c.data[i + 1]; s[2] += c.data[i + 2]; n++; }
  }
  return s.map((v) => v / Math.max(1, n));
}

function distanceGray(c, color, removeColor) {
  // 기준색에서 먼 픽셀일수록 어둡게(글자를 검게, 띠·바탕을 희게)
  const g = new Float32Array(c.width * c.height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) {
    const p = [c.data[i], c.data[i + 1], c.data[i + 2]];
    if (removeColor && cd(p, removeColor) < 60) { g[j] = 0; continue; }
    g[j] = cd(p, color);
  }
  const out = stretchGray({ width: c.width, height: c.height, data: g }, 0.01, 0.995);
  for (let j = 0; j < out.data.length; j++) out.data[j] = 255 - out.data[j];
  return out;
}

// 칸 하나 → 글자 인식에 넣을 회색 그림 여러 장 [{name, gray}]
export function ocrVariants(img, rect, trace = {}) {
  const pad = Math.round(Math.max(4, rect.h * 0.15));
  const r = clampRect(expandRect(rect, pad, pad), img.width, img.height);
  const c = crop(img, r);
  const scale = Math.max(1, Math.min(4, 64 / Math.max(8, rect.h)));
  const up = (g) => (scale > 1.05 ? resizeGray(g, g.width * scale, g.height * scale) : g);
  const gray = toGray(c);
  const out = [];
  out.push({ name: '대비 높임', gray: up(stretchGray(gray)) });
  const dom = dominantColor(c);
  const kind = trace.kind;
  if (kind === 'highlight' || kind === 'opaque') {
    const band = trace.info?.color || dom;
    out.push({ name: '색 띠 빼기', gray: up(distanceGray(c, band)) });
  } else if (kind === 'pen') {
    // 펜 색 픽셀을 바탕색으로 지우고, 바탕색과 다른 것(글자)만 남김
    const pen = trace.info?.color;
    const g = distanceGray(c, dom, null);
    if (pen) for (let i = 0, j = 0; j < g.data.length; i += 4, j++) if (cd([c.data[i], c.data[i + 1], c.data[i + 2]], pen) < 60) g.data[j] = 255;
    out.push({ name: '펜 줄 지우기', gray: up(g) });
  } else {
    out.push({ name: '바탕색 빼기', gray: up(distanceGray(c, dom)) });
  }
  if (kind === 'blur' || kind === 'unknown') {
    // 언샤프 마스크(선명하게): L + 1.5 × (L - 흐린 L)
    const base = up(stretchGray(gray));
    const b = gaussianBlurGray(base, 1.5 * scale);
    const s = new Float32Array(base.data.length);
    for (let i = 0; i < s.length; i++) s[i] = Math.max(0, Math.min(255, base.data[i] + 1.5 * (base.data[i] - b.data[i])));
    out.push({ name: '선명하게', gray: stretchGray({ width: base.width, height: base.height, data: s }) });
  }
  if (kind === 'mosaic' && trace.info?.block) {
    // 격자 풀기: 칸 크기 절반쯤으로 흐리면 네모 경계가 사라지고 글자 덩어리만 남는다
    const base = up(stretchGray(gray));
    out.push({ name: '격자 풀기', gray: stretchGray(gaussianBlurGray(base, (trace.info.block * scale) / 2.5)) });
  }
  // 흑백 나누기(오츠)
  const st = out[0].gray;
  const t = otsu(st);
  const bin = new Float32Array(st.data.length);
  let dark = 0;
  for (let i = 0; i < bin.length; i++) { bin[i] = st.data[i] > t ? 255 : 0; if (!bin[i]) dark++; }
  if (dark > bin.length / 2) for (let i = 0; i < bin.length; i++) bin[i] = 255 - bin[i]; // 글자를 검게
  out.push({ name: '흑백', gray: { width: st.width, height: st.height, data: bin } });
  return { variants: out, cropRect: r, scale };
}

// 사진 전체: 회색 + 대비 높임(너무 크면 줄임)
export function wholeImageGray(img, maxSide = 2400) {
  let g = stretchGray(toGray(img), 0.01, 0.99);
  const s = Math.max(img.width, img.height);
  let scale = 1;
  if (s > maxSide) { scale = maxSide / s; g = resizeGray(g, img.width * scale, img.height * scale); }
  return { gray: g, scale };
}
