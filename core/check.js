// 사진 점검 흐름(엔진은 어댑터로 받아서 갈아 끼움). 브라우저와 node 시험이 같은 코드를 쓴다.
//
// 엔진 어댑터 모양(src/engines/engines.js 참고):
//   ocr.recognize(grayImage, { mode: 'line'|'block', digitsOnly?: bool }) → { text, confidence(0~100), lines: [{ text, words: [{ text, confidence, bbox:{x0,y0,x1,y1} }] }] }
//   faceLandmarks.detect(rgbaImage) → [{ points: [{x,y}] (픽셀 좌표), box:{x,y,w,h} }]
//   objects.detect(rgbaImage) → [{ label, score, box:{x,y,w,h} }]
//   엔진이 없으면 { available:false, reason } 만 있다.
import { findCoverTraces, dropOpaqueNearMosaic, KIND_LABEL } from './cover-detect.js';
import { ocrVariants, wholeImageGray } from './enhance.js';
import { findPatterns, summarizeRead, maskValue, normalizeOcrText, EXPECTED_DIGITS } from './patterns.js';
import { findReflectionZones, zoomZone } from './reflect.js';
import { judgeSource } from './source.js';
import { textLinesFrom, anchorTraces, textRegions } from './text-anchor.js';
import { snapMark } from './mark.js';
import { cloneImage, fillRect, expandRect, intersect, rectArea, crop, iou } from './image.js';

export const LEVEL = {
  read: { name: '가렸는데 읽힘', color: '#d93025', order: 0 },
  exposed: { name: '안 가린 정보', color: '#d93025', order: 1 },
  meta: { name: '숨은 정보', color: '#d93025', order: 1 },
  reflectHit: { name: '비친 것이 보임', color: '#c5221f', order: 2 },
  weak: { name: '약한 가림', color: '#e37400', order: 3 },
  reflect: { name: '비칠 수 있는 곳', color: '#1a73e8', order: 4 },
  safe: { name: '잘 덮임', color: '#188038', order: 5 },
};

const WEAK_NOTE = {
  unknown: '단색으로 꽉 덮은 게 아니라면, 더 좋은 도구는 읽을 수도 있어요. 확실히 하려면 완전히 덮으세요.',
  highlight: '반투명 칠은 아래 글자가 비쳐요. 대비만 높여도 읽혀요.',
  blur: '흐림은 약하면 AI가 그대로 읽어요. 강해도 글꼴을 알면 맞혀 보는 방법이 있어요.',
  mosaic: '모자이크는 글꼴을 알면 한 글자씩 맞혀 되살리는 도구가 있어요.',
  pen: '펜 줄 사이로 글자 조각이 보여요.',
};

// 가린 칸 하나 읽어 보기: 여러 필터 × 숫자 전용/일반 인식 → 가장 믿을 만한 것
// 점수 = 개인정보 꼴이 맞음 + 읽은 숫자 수 + 확신도 + 다른 필터와 같은 숫자를 읽은 횟수(헛읽은 숫자 하나가 이기지 않게)
export async function readRegion(img, trace, ocr, { block = false } = {}) {
  const { variants } = ocrVariants(img, trace.rect, trace);
  const tries = [];
  if (block) {
    // 사용자가 짚은 칸은 여러 줄이 들어 있을 수 있다 → 첫 필터로 '한 덩어리 글' 읽기도 한 번
    const r = await ocr.recognize(variants[0].gray, { mode: 'uniform' });
    const s = summarizeRead(r.text || '');
    tries.push({ variant: variants[0].name + '(여러 줄)', block: true, digitsOnly: false, text: s.text, digits: s.digits, letters: s.letters, patterns: s.patterns, confidence: r.confidence ?? 0, d: (s.text.match(/\d/g) || []).join('') });
  }
  for (const v of variants) {
    for (const digitsOnly of [true, false]) {
      if (!digitsOnly && v.name !== '대비 높임' && v.name !== '색 띠 빼기') continue; // 일반 인식은 두 가지만
      const r = await ocr.recognize(v.gray, { mode: 'line', digitsOnly });
      const s = summarizeRead(r.text || '');
      tries.push({ variant: v.name, digitsOnly, text: s.text, digits: s.digits, letters: s.letters, patterns: s.patterns, confidence: r.confidence ?? 0, d: (s.text.match(/\d/g) || []).join('') });
    }
  }
  const votes = (x) => tries.filter((y) => y !== x && y.d && y.d === x.d).length;
  const score = (x) => (x.patterns.length ? 100 : 0) + x.digits * 2 + (x.digitsOnly ? 0 : x.letters * 0.5) + x.confidence / 10 + votes(x) * 2;
  let best = null;
  for (const t of tries) if (!best || score(t) > score(best)) best = t;
  if (best) best.votes = votes(best);
  return { best, tries };
}

// '읽혔다'고 말할 수 있는가. 모자이크·펜·강한 흐림에서 엔진이 숫자를 지어내는 일이 있어(브라우저 예시 '굵은 모자이크': 정답과 다른 12자리),
// 다른 필터에서도 같은 숫자가 나왔거나(votes) 확신도가 충분할 때만 '읽힘'이라고 한다. 아니면 '약한 가림'(주황)으로 남는다.
//   개인정보 꼴이 맞음: votes ≥ 1 또는 확신도 ≥ 60
//   꼴은 안 맞음: 숫자 6개 이상, 확신도 ≥ 55, votes ≥ 1
// dev 120장: '읽힘' 40 → 33, 숫자를 지어낸 '읽힘'(정답과 60% 미만 일치) 2 → 0, 진짜 읽힘 4장은 주황으로 내려감.
export function isReadable(best) {
  if (!best) return false;
  const votes = best.votes ?? 1;
  // 여러 줄로 읽은 것은 짚은 네모에 걸친 옆 줄(안 가린 값)일 수 있다 → 다른 필터도 같은 숫자를 읽었을 때만
  if (best.block && votes < 1) return false;
  if (best.patterns.length) return votes >= 1 || best.confidence >= 60;
  return best.digits >= 6 && best.confidence >= 55 && votes >= 1;
}

// 한국어 조사 을/를
export function eul(word) {
  const c = word.charCodeAt(word.length - 1);
  if (c < 0xac00 || c > 0xd7a3) return word + '을(를)';
  return word + ((c - 0xac00) % 28 ? '을' : '를');
}

// 한국어 조사 (으)로: 받침 없거나 ㄹ 받침이면 '로'
export function euro(word) {
  const c = word.charCodeAt(word.length - 1);
  if (c < 0xac00 || c > 0xd7a3) return word + '(으)로';
  const jong = (c - 0xac00) % 28;
  return word + (jong === 0 || jong === 8 ? '로' : '으로');
}

// 모자이크 칸이 글자 높이의 18% 이상이면 글자 모양이 남지 않는다(획보다 칸이 큼) → 엔진이 읽었다고 해도 지어낸 숫자로 본다.
// test 세트에서 맞게 읽은 모자이크는 칸/높이 0.09~0.14, 지어낸 '읽힘'은 0.2~0.5였다(이 규칙은 test 세트 결과를 보고 넣음).
export function tooCoarse(trace) {
  return trace?.kind === 'mosaic' && trace.info?.block > 0 && trace.rect?.h > 0 && trace.info.block >= 0.18 * trace.rect.h;
}

// 숫자가 아닌 글자(이름 등)를 AI가 또렷이 읽었는가: 일반 인식(숫자 전용 아님)에서 한글 2자 또는 영문 3자가 이어지고 확신도 70 이상,
// 또는 띄어 읽은 한글 3자(서로 다른 글자가 섞임, 예: 홍길동 → '흥 길 통')가 확신도 75 이상.
// 4차 독립 검증: 98.5~99% 띠 밑 이름을 확신도 79~92로 읽고도 '단색으로 꽉 덮여 AI도 못 읽었어요'(초록)라고 함.
// 고칠 때 본 세트 14벌의 진짜 단색 칠 1,500건(짚는 모양 4가지)에서 걸린 것 0건. 헛읽은 글('디 뷔 비 비 비' 등)의 확신도는 67 이하 — out/fresh/basis-letter-read.txt
export function readLetters(read) {
  for (const t of read?.tries || []) {
    if (t.digitsOnly) continue;
    const text = t.text || '';
    if (t.confidence >= 70 && /[가-힣]{2}|[A-Za-z]{3}/.test(text)) return t;
    if (t.confidence >= 75) for (const m of text.matchAll(/(?=([가-힣]) ([가-힣]) ([가-힣]))/g)) if (new Set([m[1], m[2], m[3]]).size >= 2) return t;
  }
  return null;
}

function coverFinding(trace, read, ocrAvailable) {
  const kindName = KIND_LABEL[trace.kind];
  const best = read?.best;
  const coarse = tooCoarse(trace);
  const readable = isReadable(best) && !coarse;
  const f = { source: 'cover', trace, rect: trace.rect, kind: trace.kind, kindName, read: best || null };
  if (trace.kind === 'opaque') {
    if (readable) { f.level = 'read'; f.title = `${kindName}인데 글자가 읽혀요`; }
    // 글자 인식 엔진이 없으면(불러오지 못함) 칠 밑을 읽어 보지 못했으므로 '잘 덮임'이라고 하지 않는다.
    // 그림 계산만으로는 진한 반투명 띠를 단색 칠로 볼 수 있다(독립 검증: 엔진 없는 자동 점검에서 60% 띠).
    else if (!ocrAvailable) { f.level = 'weak'; f.title = `${kindName}처럼 보이는 곳`; f.detail = '단색 칠로 보이지만, 글자 인식 엔진이 없어 AI로 읽어 보지는 못했어요.'; f.note = WEAK_NOTE.unknown; }
    // 안전장치: 단색 칠로 보였어도 AI가 번호 꼴(전화·계좌 등)을 읽어 냈으면 '잘 덮임'이라고 하지 않는다(옅은 칠일 수 있음).
    // 시험 그림 7벌의 진짜 단색 칠 176장에서는 번호 꼴이 읽힌 일이 없었다(2026-12-04 기록).
    else if (best?.patterns?.length) { f.level = 'weak'; f.title = `${kindName}처럼 보이는 곳`; f.detail = `AI가 ${eul(best.patterns[0].label)} 일부 읽었어요. 칠이 옅거나 빈틈이 있을 수 있어요.`; f.note = WEAK_NOTE.unknown; }
    // 번호 꼴이 아니어도 숫자를 8자 이상 읽었으면(전화번호 10~11자리의 절반 넘음) 초록이라고 하지 않는다.
    // 고칠 때 본 시험 세트 14벌: 단색 아닌데 단색으로 본 14건은 모두 12자 이상 읽힘, 진짜 단색 칠 초록 중 8자 이상 읽힌 것 6/747건(주황이 됨) — out/fresh/basis-digit-guard.txt
    else if ((best?.d || '').length >= 8) { f.level = 'weak'; f.title = `${kindName}처럼 보이는 곳`; f.detail = `AI가 숫자 ${best.d.length}개를 읽었어요. 칠이 옅거나 빈틈이 있을 수 있어요.`; f.note = WEAK_NOTE.unknown; }
    else if (readLetters(read)) { f.level = 'weak'; f.title = `${kindName}처럼 보이는 곳`; f.detail = 'AI가 칠 밑에서 이름 같은 글자를 읽었어요. 칠이 옅거나 빈틈이 있을 수 있어요.'; f.note = WEAK_NOTE.unknown; }
    // 칠 색이 바탕과 같은데(칠이 안 보임) 짚은 네모 안에 또렷한 글자가 있으면, 그 글자가 칠 옆 글자인지 거의 투명한 칠 밑 글자인지
    // 색으로 못 가른다(다크 모드에 어두운 반투명 칠) → AI가 읽은 숫자 수와 상관없이, 엔진이 없어도 초록이라고 하지 않는다.
    // 칠한 곳만 좁게 다시 짚으면 네모 안이 한 색이라 초록이 될 수 있다. 근거: out/fresh/basis-visible-flag.txt
    else if (trace.info?.visible === true) { f.level = 'weak'; f.title = `${kindName}처럼 보이는 곳`; f.detail = `칠 색이 바탕과 같아, 네모 안 글자가 칠 밑에서 비친 것인지 가를 수 없어요.${best?.d ? ` AI가 숫자 ${best.d.length}개를 읽었어요.` : ''} 칠한 곳만 좁게 다시 짚어 보세요.`; f.note = WEAK_NOTE.unknown; }
    // '단색으로 꽉 덮였다'고 단정하지 않는다: 칸이 글자보다 큰 모자이크·아주 센 흐림·빽빽한 펜 줄은 그림 계산으로 단색 칠과 못 가를 때가 있다(4차 독립 검증, 글자가 거의 안 남은 경우)
    else { f.level = 'safe'; f.title = '잘 덮였어요'; f.detail = '단색 칠로 보이고, AI도 못 읽었어요.'; }
  } else if (readable) {
    f.level = 'read';
    const p = best.patterns[0];
    f.title = `${euro(kindName)} 가렸는데, AI가 읽었어요`;
    f.detail = p
      ? `${p.label} ${EXPECTED_DIGITS[p.type] ? `${EXPECTED_DIGITS[p.type]}자리 중 ${Math.min(p.digits, EXPECTED_DIGITS[p.type])}자리` : `숫자 ${best.digits}개`}를 읽었어요 (${maskValue(p)})`
      : `숫자 ${best.digits}개를 읽었어요`;
    f.note = WEAK_NOTE[trace.kind];
  } else {
    f.level = 'weak';
    f.title = `${euro(kindName)} 가린 곳`;
    f.detail = !ocrAvailable ? 'AI 글자 인식 엔진이 아직 없어 읽기 시험은 못 했어요.'
      : coarse ? '모자이크 칸이 커서 이 AI는 못 읽어요.'
      : best && best.digits ? `AI가 숫자 ${best.digits}개를 읽었지만 확실하지 않아요.` : '지금 AI는 못 읽었어요.';
    f.note = WEAK_NOTE[trace.kind] + (trace.kind === 'mosaic' ? ` (칸 ${trace.info.block}px)` : '');
  }
  return f;
}

// 글자 자리 상자마다 잘라서 가린 흔적 찾기 → 원래 좌표로 돌려놓고, 상자가 겹친 곳의 같은 흔적은 하나로
function findInTextRegions(img, boxes, lines) {
  const t0 = now();
  const all = [];
  for (const b of boxes) {
    if (b.w < 24 || b.h < 16) continue;
    const part = crop(img, b);
    // 이 상자 안 글자 줄(조금 넓혀서 둘레 바탕 포함) → 바탕색·글자색·선명한 글자 기준을 여기서만 잰다
    const textRects = lines.filter((L) => L.x1 > part.offset.x && L.x0 < part.offset.x + part.width && L.y1 > part.offset.y && L.y0 < part.offset.y + part.height)
      .map((L) => ({ x: Math.round(L.x0 - 0.4 * L.h - part.offset.x), y: Math.round(L.y0 - 0.4 * L.h - part.offset.y), w: Math.round(L.x1 - L.x0 + 0.8 * L.h), h: Math.round(L.y1 - L.y0 + 0.8 * L.h) }));
    const res = findCoverTraces(part, { textRects });
    for (const r of res.regions) all.push({ ...r, rect: { x: r.rect.x + part.offset.x, y: r.rect.y + part.offset.y, w: r.rect.w, h: r.rect.h } });
  }
  let regions = [];
  for (const r of all) if (!regions.some((o) => iou(o.rect, r.rect) > 0.5)) regions.push(r);
  regions = dropOpaqueNearMosaic(regions); // 글자 자리 상자마다 따로 찾은 모자이크 칸 조각까지 합친 뒤에 한 번 더
  regions.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  regions.forEach((r, i) => { r.id = i + 1; });
  return { regions, boxes, ms: now() - t0 };
}

// 사진 전체 글자 인식 → 가리지 않은 개인정보 꼴
// both: 확신도와 상관없이 두 방식으로 다 읽고 합친다. 화면 캡처에 쓴다: 말풍선·색 띠 때문에 쪽 나누기 읽기가 한 줄만 깨지는 일이 있는데,
// 그 줄이 개인정보 줄이어도 전체 확신도는 높게 나온다. 배포 주소 브라우저 확인(#57, 2026-12-08): 지어낸 채팅 캡처를 메신저처럼 줄인 JPG에서
// 쪽 나누기 읽기가 확신도 77로 계좌 줄의 '3333'을 '='로 읽어 계좌번호를 놓쳤고, 흩어진 글자 읽기는 번호·은행·예금주를 다 읽었다.
async function wholeRead(img, ocr, { both = false } = {}) {
  const { gray, scale } = wholeImageGray(img);
  let r = await ocr.recognize(gray, { mode: 'block' });
  // 자동 쪽 나누기(psm 3)는 색 띠·말풍선이 있으면 글을 통째로 놓칠 때가 있다 → 확실한 글자 줄이 없으면 '흩어진 글자'(psm 11)로 한 번 더.
  // 표 테두리가 있는 문서 사진도 쪽 나누기가 깨져 '성명: …' 같은 줄을 못 읽는다(사용자 성적증명서 사진, 2026-12-07; 지어낸 증명서 사진에서
  // 자동 쪽 나누기 확신도 44~56·또렷한 낱말 0~13개, 흩어진 글자 82~89·50~52개). 그래서 확신도가 70 아래면 흩어진 글자로도 읽고
  // 또렷한 낱말이 더 많은 쪽을 쓴다. 화면 캡처 예시 6장은 자동 쪽 나누기 확신도 75~93이라 그대로다.
  const lines0 = textLinesFrom(r.lines, scale, img.height).length;
  const weak = !lines0 || (r.confidence ?? 0) < 70;
  if (weak || both) {
    const r2 = await ocr.recognize(gray, { mode: 'sparse' });
    const lines2 = textLinesFrom(r2.lines, scale, img.height).length;
    // 쪽 나누기 읽기가 괜찮은데 화면 캡처라서 더 읽은 것이면 글자 줄(가림 찾기 기준)은 그대로 두고, 흩어진 글자 읽기는 '안 가린 정보'를 더 찾는 데만 쓴다
    if (weak && lines2 && (!lines0 || clearWords(r2) > clearWords(r))) return { r: r2, scale, other: r };
    return { r, scale, other: r2 };
  }
  return { r, scale };
}

// 또렷한 낱말 수: 확신도 70 이상이고 한글 2자·숫자 2자·영문 3자가 든 낱말
function clearWords(r) {
  let n = 0;
  for (const L of r.lines || []) for (const w of L.words || []) if ((w.confidence ?? 0) >= 70 && /[가-힣]{2}|\d{2}|[A-Za-z]{3}/.test(w.text || '')) n++;
  return n;
}

function exposedFindings({ r, scale }, coveredRects) {
  const out = [];
  const lines = r.lines || [];
  const lineText = (L) => (L?.words || []).map((w) => w.text).join(' ');
  lines.forEach((line, li) => {
    // 줄 글자와 단어 위치 잇기
    let text = '', spans = [];
    for (const w of line.words || []) {
      if (text) text += ' ';
      spans.push({ start: text.length, end: text.length + w.text.length, bbox: w.bbox });
      text += w.text;
    }
    // 앞뒤 줄 글자는 은행 이름 같은 곁 낱말을 볼 때만 쓴다(patterns.js nearBank)
    for (const p of findPatterns(text, { context: { before: lineText(lines[li - 1]), after: lineText(lines[li + 1]) } })) {
      const ws = spans.filter((s) => s.start < p.end && p.start < s.end);
      if (!ws.length) continue;
      // 세로로 선 '낱말'·위아래로 쌓인 낱말(글자 인식이 표의 세로 칸을 한 줄로 읽음)은 번호·이름 꼴로 보지 않는다. 번호·이름은 가로로 쓴다
      // (지어낸 증명서 사진의 쪽 나누기 읽기: 38×566px 자리에서 송장번호 꼴, 2026-12-07)
      const hs = ws.map((s) => s.bbox.y1 - s.bbox.y0).sort((a, b) => a - b);
      const spanH = Math.max(...ws.map((s) => s.bbox.y1)) - Math.min(...ws.map((s) => s.bbox.y0));
      const spanW = Math.max(...ws.map((s) => s.bbox.x1)) - Math.min(...ws.map((s) => s.bbox.x0));
      // 다만 가로로 긴 값은 남긴다: 사용자 실제 성적증명서 사진(2026-12-08)에서 생년월일 줄의 깨진 글자 몇 개가 줄 높이 두 배로 읽혀
      // 값 전체 높이가 낱말 높이의 2.3배가 됐지만, 값의 너비는 높이보다 훨씬 컸다(가로로 쓴 한 줄).
      if (spanH > spanW || (spanH > 2 * hs[hs.length >> 1] && spanH > 0.5 * spanW)) continue;
      const x0 = Math.min(...ws.map((s) => s.bbox.x0)) / scale, y0 = Math.min(...ws.map((s) => s.bbox.y0)) / scale;
      const x1 = Math.max(...ws.map((s) => s.bbox.x1)) / scale, y1 = Math.max(...ws.map((s) => s.bbox.y1)) / scale;
      const rect = { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
      // 가린 칸 안이면 그 칸이 이미 알려 줌
      if (coveredRects.some((c) => rectArea(intersect(c, rect)) > 0.3 * rectArea(rect))) continue;
      out.push({ source: 'exposed', level: 'exposed', rect, pattern: p, title: `가리지 않은 ${p.label}이 보여요`, detail: `${maskValue(p)} — 올리기 전에 덮을지 보세요.` });
    }
  });
  return { findings: out, text: normalizeOcrText(r.text || '') };
}

// onStep(단계, 문구)이 약속(Promise)을 돌려주면 기다린다 → 화면이 단계마다 다시 그려질 틈을 준다
// 자동으로 '가린 곳'이라고 말할 종류. 흐림·반투명 칠·펜은 무늬만으로는 실제 사진에서 헛짚는다(#52: 처음 보는 가린 사진 10장에서 진짜 가림 0, 엉뚱한 곳 3~4장).
// 그런 가림은 사용자가 '가린 곳 짚기'로 알려 주면 checkMarks()가 읽어 본다.
export const AUTO_KINDS = ['mosaic', 'opaque'];

// capture: 화면 캡처인가(true/false). 화면은 처음 고른 그림으로 한 번 정해 넘긴다(덮은 뒤 다시 점검하면 단색 칸 때문에 더 캡처처럼 보이므로).
// 넘기지 않으면 이 그림의 화소로 가늠한다(source.js).
export async function checkPhoto(img, engines, { onStep = () => {}, skipWhole = false, anchor = true, autoKinds = AUTO_KINDS, capture } = {}) {
  const t0 = now();
  const source = capture === undefined ? judgeSource(img) : { capture: !!capture, why: 'given', flat: null };
  const ocrOk = !!engines.ocr?.available;
  const findings = [];
  // 1) 사진 전체 글자를 먼저 읽는다. 2) 글자 덩어리 둘레만 잘라 그 안에서 가린 흔적을 찾는다.
  // 3) 찾은 흔적도 글자 줄 곁에 붙은 것만 '가림'으로 본다. → 배경 흐림·피부·하늘을 가림으로 보는 헛경고를 막는다(#51).
  let whole = null, traces, regions, dropped = [];
  if (ocrOk) {
    await onStep('whole', '사진 속 글자 줄 찾는 중');
    whole = await wholeRead(img, engines.ocr, { both: source.capture });
    const lines = textLinesFrom(whole.r.lines, whole.scale, img.height);
    await onStep('trace', '글자 자리에서 가린 흔적 찾는 중');
    traces = anchor ? findInTextRegions(img, textRegions(lines, img.width, img.height), lines) : findCoverTraces(img);
    regions = traces.regions;
    if (anchor) ({ kept: regions, dropped } = anchorTraces(traces.regions, lines, img));
    traces.lines = lines;
  } else {
    await onStep('trace', '가린 흔적 찾는 중');
    traces = findCoverTraces(img);
    regions = traces.regions;
  }
  if (autoKinds !== 'all') {
    const allow = new Set(autoKinds);
    dropped = [...dropped, ...regions.filter((r) => !allow.has(r.kind)).map((r) => ({ ...r, why: 'kind' }))];
    regions = regions.filter((r) => allow.has(r.kind));
  }
  traces.kept = regions; traces.dropped = dropped;
  await onStep('read', ocrOk ? `가린 곳 ${regions.length}군데를 AI가 읽어 보는 중` : 'AI 글자 인식 엔진 없음 — 읽기 시험은 건너뜀');
  for (const t of regions) {
    const read = ocrOk ? await readRegion(img, t, engines.ocr) : null;
    findings.push(coverFinding(t, read, ocrOk));
  }
  if (whole && !skipWhole) {
    const covered = regions.map((t) => expandRect(t.rect, 4));
    const ex = exposedFindings(whole, covered);
    // 두 번 읽었으면 다른 읽기에서만 찾은 값도 더한다(같은 자리는 한 번만). 한쪽만 쓰면 다른 쪽이 찾던 값을 놓쳤다
    // (반실제 그림 comp-dev-clean-003: 흩어진 글자 읽기를 고르자 쪽 나누기 읽기가 찾던 계좌번호 2개가 빠짐, 2026-12-07)
    if (whole.other) {
      for (const f of exposedFindings({ r: whole.other, scale: whole.scale }, covered).findings) {
        if (!ex.findings.some((g) => rectArea(intersect(g.rect, f.rect)) > 0.3 * Math.min(rectArea(g.rect), rectArea(f.rect)))) ex.findings.push(f);
      }
    }
    findings.push(...ex.findings);
  }
  await onStep('reflect', '비칠 수 있는 곳 찾는 중');
  const zones = await findReflectionZones(img, engines, { capture: source.capture });
  for (const z of zones.zones) {
    const zoom = zoomZone(img, z.rect);
    const f = { source: 'reflect', level: 'reflect', rect: z.rect, zone: z, zoom, title: `${z.label}: 키워서 보세요`, detail: z.why };
    if (engines.faceLandmarks?.available) {
      const faces = await engines.faceLandmarks.detect(zoom.img);
      f.facesInside = faces.length;
    }
    // 물체 칸에서 비친 글자는 꺼진 화면에서만 센다: 켜진 화면 속 글자는 비친 것이 아니라 화면 내용이고(그 안의 개인정보는 '안 가린 정보'가 찾음),
    // 차·유리잔 칸 안 글자는 번호판·간판이다. 사용자 실제 성적증명서 사진(2026-12-07)에서 종이 전체를 화면으로 본 칸이
    // '비친 글자'(빨강, 덮을 칸)가 되어 [위험한 칸 모두 완전히 덮기]가 사진을 통째로 검게 칠했다. 눈동자·선글라스 칸은 전처럼 센다.
    if (ocrOk && (z.type !== 'object' || z.dark)) {
      const r = await engines.ocr.recognize(wholeImageGray(zoom.img).gray, { mode: 'block' });
      const s = summarizeRead(r.text || '');
      f.charsInside = s.digits + s.letters;
    }
    // 사진의 4분의 1보다 큰 칸은 빨강(모두 덮기 대상)으로 만들지 않는다(사진 대부분을 칠하는 것은 고치는 방법이 아님). 파랑 안내로만 남긴다.
    const huge = z.rect.w * z.rect.h > 0.25 * img.width * img.height;
    if (huge) f.detail = `${z.why} 사진의 큰 부분이라 [위험한 칸 모두 완전히 덮기]에는 넣지 않았어요. 키운 그림을 보고 판단하세요.`;
    if (!huge && (f.facesInside || f.charsInside >= 3)) {
      f.level = 'reflectHit';
      f.detail = [f.facesInside ? `비친 사람 얼굴 ${f.facesInside}개` : '', f.charsInside >= 3 ? `비친 글자 ${f.charsInside}개` : ''].filter(Boolean).join(', ') + '가 보여요.';
    }
    findings.push(f);
  }
  orderFindings(findings);
  await onStep('done', '정리 끝');
  return {
    findings,
    traces,
    engines: { ocr: ocrOk, faceLandmarks: !!engines.faceLandmarks?.available, objects: !!engines.objects?.available, reflectNote: zones.note },
    source,
    summary: summarize(findings),
    ms: now() - t0,
  };
}

// 짚은 곳 결과 하나를 자동 점검 결과에 합친다. 같은 자리를 자동 점검도 찾았으면 짚은 쪽 하나만 남긴다.
//  - 자동 가림 칸이 짚은 네모 안에 절반 이상 들어가면 뺀다.
//  - '안 가린 정보'가 짚은 가림 칸(흔적에 맞춘 칸) 안에 절반 이상 들어가고 짚은 곳이 빨강·주황이면 뺀다
//    (반투명 형광펜 아래 번호를 '가렸는데 읽힘'과 '안 가린 정보'로 두 번 세지 않게).
//    짚은 곳이 초록(잘 덮임)이면 남긴다 — 대충 그린 네모 곁에 드러난 번호를 숨기지 않게.
export function mergeMarkFinding(findings, f) {
  const inside = (r, box) => !!(r && box) && rectArea(intersect(r, box)) >= 0.5 * rectArea(r);
  const kept = findings.filter((x) => {
    // 짚은 네모 안의 자동 가림 칸은 짚은 결과로 바꾼다. 다만 짚은 결과가 더 순하면(예: 검은 칠 초록 + 옆 모자이크 주황을 한 네모로 짚음) 자동 경고를 남긴다
    if (x.source === 'cover' && inside(x.rect, f.mark) && LEVEL[f.level].order <= LEVEL[x.level].order) return false;
    // 짚은 곳이 '단색 칠인데 주황'(칠이 옅을 수 있음)이면 그 안의 안 가린 번호(빨강)는 남긴다. 다른 짚기는 같은 번호를 두 번 세지 않게 지운다
    if (x.source === 'exposed' && f.level !== 'safe' && !(f.kind === 'opaque' && f.level === 'weak') && inside(x.rect, f.rect)) return false;
    return true;
  });
  kept.push(f);
  return kept;
}

// 위험한 것부터, 같은 등급은 위에서 아래로. 번호를 다시 붙인다.
export function orderFindings(findings) {
  findings.sort((a, b) => LEVEL[a.level].order - LEVEL[b.level].order || (a.rect?.y ?? -1) - (b.rect?.y ?? -1));
  findings.forEach((f, i) => { f.no = i + 1; });
  return findings;
}

export function summarize(findings) {
  const c = (lv) => findings.filter((f) => f.level === lv).length;
  const read = c('read'), exposed = c('exposed'), weak = c('weak'), safe = c('safe'), meta = c('meta'), refl = c('reflect') + c('reflectHit');
  const covers = findings.filter((f) => f.source === 'cover' || f.source === 'mark').length;
  const marks = findings.filter((f) => f.source === 'mark').length;
  let headline;
  if (read) headline = `가렸는데, AI는 읽습니다 — 가린 곳 ${covers}군데 중 ${read}군데를 읽었어요`;
  else if (exposed) headline = `안 가린 개인정보가 ${exposed}개 보여요`;
  else if (meta) headline = '사진 파일에 찍은 곳(GPS 위치)이 들어 있어요';
  else if (weak) headline = `약하게 가린 곳이 ${weak}군데 있어요`;
  else if (covers) headline = '가린 곳은 모두 잘 덮였어요';
  else headline = '안 가린 개인정보 꼴은 못 찾았어요';
  return { read, exposed, weak, safe, meta, reflect: refl, covers, marks, headline, fixable: read + exposed + weak + c('reflectHit') };
}

// 파일 속 숨은 정보(readExif 결과) → 알림. 위치가 있을 때만 알린다(값은 보여 주지 않음).
export function metaFindings(exif) {
  if (!exif?.gps) return [];
  const more = [exif.time && '찍은 날짜', exif.device && '기기 이름'].filter(Boolean);
  return [{
    source: 'meta', level: 'meta', rect: null,
    title: '사진 파일에 찍은 곳(GPS 위치)이 들어 있어요',
    detail: `파일을 그대로 보내면 집·학교 위치가 함께 갈 수 있어요(올리는 곳에 따라 지워 주기도 해요).${more.length ? ` ${more.join('·')}도 들어 있어요.` : ''}`,
    note: "'숨은 정보 지운 사진 저장'으로 저장한 사진은 숨은 정보 없이 저장돼요.",
  }];
}

// 돋보기 자리 직접 읽어 보기(사용자가 짚은 곳). 자동으로 못 찾은 가림도 사람이 짚으면 AI가 읽어 본다.
// 여러 줄이 들어 있을 수 있어 '한 덩어리 글' 방식으로 읽고, 필터 몇 가지 중 개인정보 꼴·숫자를 가장 많이 읽은 것을 고른다.
export async function readSpot(img, rect, ocr) {
  const { variants } = ocrVariants(img, rect, { kind: 'spot' });
  let best = null;
  for (const v of variants.slice(0, 3)) {
    const r = await ocr.recognize(v.gray, { mode: 'uniform' });
    const s = summarizeRead(r.text || '');
    const cand = { ...s, confidence: r.confidence ?? 0 };
    if (!best || cand.patterns.length > best.patterns.length || (cand.patterns.length === best.patterns.length && cand.digits > best.digits)) best = cand;
  }
  if (!best) return { level: 'none', message: 'AI가 이 자리를 읽지 못했어요.' };
  const p = best.patterns[0];
  if (p) return { level: 'read', message: `AI가 ${eul(p.label)} 읽었어요 (${maskValue(p)}). 완전히 덮는 게 좋아요.` };
  if (best.digits >= 4) return { level: 'weak', message: `AI가 숫자 ${best.digits}개를 읽었어요. 개인정보라면 덮으세요.` };
  return { level: 'none', message: 'AI가 이 자리에서 숫자·개인정보 꼴을 못 읽었어요. "못 읽음"이 "안전"은 아니에요.' };
}

// 사용자가 짚은 곳(가린 자리) 점검. 가린 사람은 어디를 가렸는지 알므로 위치를 짐작하지 않는다 → 헛경고가 구조상 없다.
// 짚은 네모 안에서 가림 흔적을 찾아 종류(불투명·형광펜·모자이크·흐림·펜)를 가르고, 흔적에 맞춰 칸을 좁힌다(대충 짚어도 되게).
// 흔적을 못 찾으면 종류 '모름'으로 짚은 네모 그대로 읽어 본다.
export async function checkMarks(img, marks, engines) {
  const ocrOk = !!engines.ocr?.available;
  const out = [];
  for (const m of marks) {
    const rect = clampRectTo(m, img.width, img.height);
    if (rect.w < 4 || rect.h < 4) continue;
    const trace = snapMark(img, rect);
    // (짚은 네모 전체를 읽는 것도 재 봤지만 흐림을 '읽힘'으로 잡는 비율이 떨어져(중간 흐림 53% → 30%) 흔적에 맞춘 칸을 읽는다)
    const read = ocrOk ? await readRegion(img, trace, engines.ocr, { block: true }) : null;
    out.push(markFinding(trace, rect, read, ocrOk));
  }
  return out;
}

function clampRectTo(r, W, H) {
  const x = Math.max(0, Math.round(r.x)), y = Math.max(0, Math.round(r.y));
  return { x, y, w: Math.max(0, Math.min(W, Math.round(r.x + r.w)) - x), h: Math.max(0, Math.min(H, Math.round(r.y + r.h)) - y) };
}

function markFinding(trace, mark, read, ocrOk) {
  const f = coverFinding(trace, read, ocrOk);
  f.source = 'mark';
  f.mark = mark;
  const best = read?.best;
  if (f.level === 'read') {
    const p = best.patterns[0];
    f.title = trace.kind === 'unknown' ? '짚은 곳을 AI가 읽었어요' : `${euro(trace.kindName || KIND_LABEL[trace.kind])} 가렸는데, AI가 읽었어요`;
    if (!p) f.detail = `숫자 ${best.digits}개를 읽었어요 (${maskDigits(best.d)})`;
  } else if (f.level === 'weak' && trace.kind === 'opaque') {
    // 단색 칠로 보였지만 AI가 번호 꼴을 읽어 주황이 된 경우: coverFinding의 글을 그대로 둔다('못 읽었어요'라고 하면 앞뒤가 안 맞음)
  } else if (f.level === 'weak') {
    f.title = trace.kind === 'unknown' ? '짚은 곳: AI는 못 읽었어요' : `${euro(KIND_LABEL[trace.kind])} 가린 곳: AI는 못 읽었어요`;
    if (tooCoarse(trace)) f.detail = '모자이크 칸이 커서 이 AI는 못 읽어요. "못 읽음"이 "안전"은 아니에요.';
    else if (best && best.digits >= 3) { f.title = '짚은 곳: AI가 일부를 읽었어요'; f.detail = `숫자 ${best.digits}개를 읽었지만 확실하지 않아요. 개인정보라면 완전히 덮으세요.`; }
    else if (readLetters(read)) { f.title = '짚은 곳: AI가 글자를 읽었어요'; f.detail = '이름 같은 글자를 읽었어요. 개인정보라면 완전히 덮으세요.'; }
    else f.detail = ocrOk ? '지금 이 AI는 못 읽었어요. "못 읽음"이 "안전"은 아니에요.' : f.detail;
  }
  return f;
}

// 읽은 숫자를 화면에 낼 때 끝 2자리만
function maskDigits(d = '') { return d.length <= 2 ? '*'.repeat(d.length) : '*'.repeat(d.length - 2) + d.slice(-2); }

// '이 칸 완전히 덮기': 칸보다 조금 크게 불투명 칠. 원본은 건드리지 않고 새 그림을 돌려준다.
export function coverRegions(img, rects, color = [0, 0, 0, 255]) {
  const out = cloneImage(img);
  for (const r of rects) fillRect(out, expandRect(r, 3), color);
  return out;
}

function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
