// 비칠 수 있는 곳 찾기(눈·선글라스·꺼진 화면·차 유리 등) — 엔진 결과를 받아 '키워 볼 칸'을 만드는 순수 JS.
// 얼굴 점(MediaPipe Face Landmarker, 478점)과 물체 찾기(EfficientDet-Lite0, COCO 80종) 결과를 쓴다.
// 화질을 AI로 키우지 않는다(단순 보간만). 엔진이 없으면 '돋보기'(사용자가 눌러 키워 보기)로 대신한다.
import { crop, toGray, clampRect, expandRect, resizeGray } from './image.js';

// MediaPipe 얼굴 점 478개 중 눈 윤곽 번호. @mediapipe/tasks-vision 1.3.0의 FaceLandmarker.FACE_LANDMARKS_LEFT_EYE/RIGHT_EYE와 같음을 확인함(2026-12-04 [시험])
export const EYE_IDX = {
  right: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
  left: [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
};

// COCO 물체 중 겉면에 비칠 수 있는 것
export const REFLECTIVE = {
  tv: { label: 'TV·모니터 화면', screen: true },
  laptop: { label: '노트북 화면', screen: true },
  'cell phone': { label: '휴대폰 화면', screen: true },
  microwave: { label: '전자레인지 문' },
  oven: { label: '오븐 문' },
  refrigerator: { label: '냉장고 문' },
  car: { label: '자동차 유리·차체' },
  bus: { label: '버스 창' },
  'wine glass': { label: '유리잔' },
  clock: { label: '시계 유리' },
};

function meanLum(img, r) {
  const g = toGray(crop(img, r));
  let s = 0; for (const v of g.data) s += v;
  return g.data.length ? s / g.data.length : 0;
}

export function eyeZones(faces, img) {
  const out = [];
  faces.forEach((f, fi) => {
    for (const side of ['right', 'left']) {
      const pts = EYE_IDX[side].map((i) => f.points?.[i]).filter(Boolean);
      if (pts.length < 6) continue;
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const ew = Math.max(8, x1 - x0), eh = Math.max(4, y1 - y0);
      // 안경알·선글라스 렌즈까지 들어가게 가로 1.8배, 세로는 눈 너비만큼
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const w = Math.max(24, ew * 1.8), h = Math.max(24, Math.max(eh * 3, ew * 1.1));
      const rect = clampRect({ x: cx - w / 2, y: cy - h / 2, w, h }, img.width, img.height);
      if (rect.w < 8 || rect.h < 8) continue;
      const lum = meanLum(img, rect);
      const sunglasses = lum < 70;
      out.push({
        type: sunglasses ? 'sunglasses' : 'eye', face: fi, side, rect,
        label: sunglasses ? '선글라스 렌즈' : '눈동자',
        why: sunglasses ? '어두운 렌즈는 거울처럼 앞의 풍경·사람을 비춰요.' : '눈동자에 앞의 풍경이 비칠 수 있어요(가까이 찍은 사진).',
        priority: sunglasses ? 2 : 1,
      });
    }
  });
  return out;
}

// capture: 화면 캡처로 본 그림(source.js judgeSource). 캡처에는 사진 속 기기가 없으므로 화면(TV·노트북·휴대폰) 칸을 만들지 않는다.
export function objectZones(objs, img, { capture = false } = {}) {
  const out = [];
  for (const o of objs) {
    const def = REFLECTIVE[o.label];
    if (!def || (o.score ?? 1) < 0.3) continue;
    if (def.screen && capture) continue;
    const rect = clampRect(o.box, img.width, img.height);
    if (rect.w < 16 || rect.h < 16) continue;
    let dark = false, why = '겉면에 사람·방 안이 비칠 수 있어요.';
    if (def.screen) {
      // 화면 가운데 70%의 밝기: 꺼진 화면(어두움)은 거울처럼 비친다
      const inner = { x: rect.x + rect.w * 0.15, y: rect.y + rect.h * 0.15, w: rect.w * 0.7, h: rect.h * 0.7 };
      dark = meanLum(img, clampRect(inner, img.width, img.height)) < 60;
      why = dark ? '꺼진 화면은 거울처럼 찍는 사람을 비춰요.' : '켜진 화면이라도 겉유리에 비칠 수 있어요.';
      // 켜진 화면이 그림 거의 전체(가로·세로 90% 이상)면 사진 속 기기가 아니라 화면 캡처나 화면만 찍은 그림이다(캡처로 못 알아본 경우 대비).
      // 꺼진 화면은 그래도 남긴다(꺼진 TV를 가까이 찍으면 찍는 사람이 비침).
      if (!dark && rect.w >= 0.9 * img.width && rect.h >= 0.9 * img.height) continue;
    }
    out.push({ type: 'object', object: o.label, rect, label: dark ? `꺼진 ${def.label}` : def.label, why, priority: dark ? 3 : 1, score: o.score, screen: !!def.screen, dark });
  }
  // 화면이 아닌 물건(차·버스·유리잔·시계 등)은 종류마다 가장 큰 것 하나만 안내한다. 차·버스는 사진의 2% 이상일 때만
  // (멀리 지나가는 차는 비친 것이 안 보임). 작은 시계·유리잔은 크기를 따지지 않는다.
  // (승인 #54 브라우저 확인: 차 사진 한 장에 '자동차 유리·차체' 안내가 1~4개씩 나와 너무 많았음)
  const best = new Map();
  for (const z of out) {
    if (z.screen) continue;
    const a = z.rect.w * z.rect.h;
    if ((z.object === 'car' || z.object === 'bus') && a < 0.02 * img.width * img.height) continue;
    const cur = best.get(z.object);
    if (!cur || a > cur.rect.w * cur.rect.h) best.set(z.object, z);
  }
  return out.filter((z) => z.screen || best.get(z.object) === z);
}

export async function findReflectionZones(img, engines, { capture = false } = {}) {
  const zones = [];
  const notes = [];
  if (engines.faceLandmarks?.available) zones.push(...eyeZones(await engines.faceLandmarks.detect(img), img));
  else notes.push('얼굴 점 엔진 없음');
  if (engines.objects?.available) zones.push(...objectZones(await engines.objects.detect(img), img, { capture }));
  else notes.push('물체 찾기 엔진 없음');
  zones.sort((a, b) => b.priority - a.priority);
  return { zones: zones.slice(0, 6), note: notes.length ? notes.join(', ') + ' → 돋보기로 직접 키워 보세요' : '' };
}

// 칸 키우기: 긴 변이 target px가 되게(최대 4배) 단순 보간. 결과는 RGBA.
export function zoomZone(img, rect, target = 360) {
  const r = clampRect(expandRect(rect, Math.round(rect.w * 0.1), Math.round(rect.h * 0.1)), img.width, img.height);
  const c = crop(img, r);
  const f = Math.max(1, Math.min(4, target / Math.max(c.width, c.height)));
  const nw = Math.round(c.width * f), nh = Math.round(c.height * f);
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let ch = 0; ch < 4; ch++) {
    const g = { width: c.width, height: c.height, data: new Float32Array(c.width * c.height) };
    for (let i = 0; i < g.data.length; i++) g.data[i] = c.data[i * 4 + ch];
    const z = resizeGray(g, nw, nh);
    for (let i = 0; i < z.data.length; i++) out[i * 4 + ch] = z.data[i];
  }
  return { img: { width: nw, height: nh, data: out }, rect: r, factor: f };
}

// 돋보기(엔진 없이도 됨): 누른 자리 둘레를 키워 보기
export function magnifier(img, x, y, size = 120, target = 360) {
  return zoomZone(img, { x: x - size / 2, y: y - size / 2, w: size, h: size }, target);
}
