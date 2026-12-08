// 화면 스크립트. 점검 논리는 core/, AI 엔진은 engines/ 에 있다. 네트워크로 사진을 보내는 코드는 없다.
// 흐름: 사진 고르기 → 자동 점검(안 가린 개인정보·모자이크·검은 칠·비칠 수 있는 곳·파일 속 위치) → '가린 곳 짚기'로 사용자가 가린 자리를 알려 주면 AI가 읽어 봄
import { checkPhoto, checkMarks, coverRegions, readSpot, summarize, orderFindings, metaFindings, mergeMarkFinding, LEVEL } from './core/check.js';
import { readExif } from './core/exif.js';
import { judgeSource } from './core/source.js';
import { magnifier } from './core/reflect.js';
import { loadBrowserEngines, nullEngines } from './engines/engines.js';

const $ = (id) => document.getElementById(id);
const MAX_SIDE = 2600;
let engines = nullEngines('불러오는 중');
let work = null;        // 지금 점검·고치는 그림 {width,height,data}
let result = null;
let changed = false;
let lensRect = null;
let enginesReady = null; // 엔진을 다 올릴 때까지 기다리는 약속
let exif = null;        // 고른 파일의 숨은 정보(위치 등)
let source = null;      // 화면 캡처인가(처음 고른 그림으로 한 번 정함, source.js)
let marks = [];         // 사용자가 짚은 곳(그림 좌표)
let marking = false;    // '가린 곳 짚기' 중인가
let drag = null;        // 끌고 있는 네모
let pending = null;     // AI가 읽는 중인 네모
let busy = false;

init();

async function init() {
  $('file').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) startWith(f); e.target.value = ''; });
  $('again').addEventListener('click', () => { setMarking(false); show('start'); });
  $('recheck').addEventListener('click', () => { $('markStatus').textContent = ''; runCheck(); });
  $('coverAll').addEventListener('click', coverAll);
  $('markMode').addEventListener('click', () => setMarking(!marking));
  const v = $('view');
  v.addEventListener('click', onTapView);
  v.addEventListener('pointerdown', onDown);
  v.addEventListener('pointermove', onMove);
  v.addEventListener('pointerup', onUp);
  v.addEventListener('pointercancel', () => { drag = null; drawView(); });
  $('lensClose').addEventListener('click', () => { $('lens').hidden = true; });
  $('lensCover').addEventListener('click', () => { if (lensRect) { applyCover([lensRect]); $('lens').hidden = true; } });
  $('lensRead').addEventListener('click', onLensRead);
  loadSamples();
  const st = $('engineStatus');
  enginesReady = loadBrowserEngines({ base: './vendor/', onProgress: () => {} });
  try {
    const r = await enginesReady;
    engines = r.engines;
    const ok = engines.ocr.available || engines.faceLandmarks.available;
    st.textContent = ok
      ? `AI 준비 끝: ${[engines.ocr.available && '글자 인식', engines.faceLandmarks.available && '얼굴 점', engines.objects.available && '물체 찾기'].filter(Boolean).join(' · ')} — 이제 와이파이를 꺼도 돼요.`
      : `AI 엔진 파일이 아직 없어요(시험판). 가린 흔적 찾기만 하고, '읽어 보기'는 건너뛰어요. (${engines.ocr.reason || ''})`;
    st.classList.toggle('ok', ok);
  } catch (e) {
    st.textContent = 'AI 엔진을 못 불러왔어요: ' + (e.message || e);
  }
}

async function loadSamples() {
  try {
    const list = await (await fetch('samples/samples.json')).json();
    const box = $('samples');
    for (const s of list) {
      const b = document.createElement('button');
      b.type = 'button';
      const im = document.createElement('img');
      im.src = 'samples/' + s.file; im.alt = '';
      b.append(im, document.createTextNode(s.title));
      b.addEventListener('click', async () => startWith(await (await fetch('samples/' + s.file)).blob(), s));
      box.appendChild(b);
    }
  } catch { /* 예시가 없어도 됨 */ }
}

function show(id) {
  for (const s of ['start', 'progress', 'result']) $(s).hidden = s !== id;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function startWith(blob, sample = null) {
  exif = null;
  try { exif = readExif(new Uint8Array(await blob.arrayBuffer())); } catch { exif = null; }
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch { $('engineStatus').textContent = '이 사진 형식은 열 수 없어요. JPG나 PNG로 골라 주세요.'; show('start'); return; }
  const f = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * f); c.height = Math.round(bmp.height * f);
  // 읽기 전용 그림판(willReadFrequently): 휴대폰에서 큰 사진을 그린 뒤 그래픽 메모리가 모자라면 픽셀이 모두 0(검정)으로 읽힐 수 있다
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const id = g.getImageData(0, 0, c.width, c.height);
  if (looksBlank(id)) {
    $('engineStatus').textContent = '사진을 그리지 못했어요(휴대폰 메모리가 모자랐을 수 있어요). 화면 캡처로 찍거나 작은 사진으로 다시 골라 주세요.';
    show('start'); return;
  }
  work = { width: id.width, height: id.height, data: id.data };
  source = judgeSource(work, { name: blob.name || sample?.file || '', format: exif?.format || '', camera: !!exif?.camera });
  changed = false;
  // 예시 사진은 가린 곳을 미리 짚어 둔다(사진 좌표 → 줄인 그림 좌표)
  marks = (sample?.marks || []).map((r) => ({ x: Math.round(r.x * f), y: Math.round(r.y * f), w: Math.round(r.w * f), h: Math.round(r.h * f) }));
  $('markStatus').textContent = marks.length ? '예시는 가린 곳을 미리 짚어 두었어요. 다른 곳도 짚어 보세요.' : '';
  clearSave();
  setMarking(false);
  await runCheck();
}

// 그림이 통째로 비었는가: 고르게 뽑은 픽셀이 모두 투명하거나 모두 같은 색(완전 검정 등)
function looksBlank(id) {
  // 가로·세로 64칸 격자로 고르게 본다(한 줄로 건너뛰며 보면 너비와 맞아떨어져 몇 세로줄만 볼 수 있음, 독립 검토 2026-12-07)
  const d = id.data, W = id.width, H = id.height;
  let transparent = 0, same = 0, tot = 0;
  const r0 = d[0], g0 = d[1], b0 = d[2];
  for (let gy = 0; gy < 64; gy++) {
    const y = Math.min(H - 1, Math.floor(((gy + 0.5) * H) / 64));
    for (let gx = 0; gx < 64; gx++) {
      const p = (y * W + Math.min(W - 1, Math.floor(((gx + 0.5) * W) / 64))) * 4; tot++;
      if (d[p + 3] === 0) transparent++;
      if (d[p] === r0 && d[p + 1] === g0 && d[p + 2] === b0) same++;
    }
  }
  return transparent === tot || (same === tot && r0 + g0 + b0 === 0);
}

async function runCheck() {
  if (!work) return;
  show('progress');
  if (enginesReady) {
    $('stepNow').textContent = 'AI 엔진을 올리는 중(처음 한 번만)…';
    try { await enginesReady; } catch { /* 엔진 없이 진행 */ }
  }
  const order = ['whole', 'trace', 'read', 'reflect'];
  for (const li of $('steps').children) li.className = '';
  const mark = (step, msg) => {
    const i = order.indexOf(step);
    [...$('steps').children].forEach((li, k) => {
      li.className = k < i || step === 'done' ? 'done' : k === i ? 'doing' : '';
      if (!engines.ocr.available && (order[k] === 'read' || order[k] === 'whole') && (k < i || step === 'done')) li.className = 'skip';
    });
    $('stepNow').textContent = msg || '';
  };
  // 단계마다 화면이 바뀔 틈을 준다
  const tick = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  result = await checkPhoto(work, engines, { onStep: (s, m) => { mark(s, m); return tick(); }, capture: source?.capture });
  if (marks.length) {
    $('stepNow').textContent = `짚은 곳 ${marks.length}군데를 AI가 읽어 보는 중`;
    await tick();
    for (const m of marks) {
      const [f] = await checkMarks(work, [m], engines);
      if (f) { f.markRef = m; result.findings = mergeMarkFinding(result.findings, f); }
    }
  }
  result.findings.push(...metaFindings(exif));
  orderFindings(result.findings);
  result.summary = summarize(result.findings);
  render();
  show('result');
}

function render() {
  const s = result.summary;
  const h = $('headline');
  h.textContent = s.headline;
  h.className = 'headline ' + (s.read || s.exposed || s.meta ? 'bad' : s.weak ? '' : s.covers ? 'good' : '');
  drawView();
  const ol = $('findings');
  ol.innerHTML = '';
  for (const f of result.findings) ol.appendChild(card(f));
  if (!result.findings.length) {
    const li = document.createElement('li');
    li.className = 'finding';
    li.textContent = result.engines.ocr
      ? "안 가린 개인정보 꼴·모자이크·검은 칠을 못 찾았어요. 흐림·형광펜·펜으로 가린 곳이 있다면 '가린 곳 짚기'로 알려 주세요."
      : '가린 흔적을 못 찾았어요. (글자 인식 엔진이 없어 안 가린 개인정보는 보지 못했어요.)';
    ol.appendChild(li);
  }
  if (result.engines.reflectNote) {
    const li = document.createElement('li');
    li.className = 'finding reflect';
    li.innerHTML = '<span class="no">?</span><h3>비친 곳은 직접 키워 보세요</h3>';
    const p = document.createElement('p'); p.textContent = '사진을 누르면 돋보기로 키워져요. 눈동자·선글라스·꺼진 TV·거울에 사람이나 글자가 비쳤는지 보세요.';
    li.appendChild(p); ol.appendChild(li);
  }
  $('coverAll').disabled = !result.findings.some((f) => isFixable(f));
  prepareSave();
}

function isFixable(f) { return !!f.rect && ['read', 'exposed', 'weak', 'reflectHit'].includes(f.level) && !f.covered; }
// 덮을 자리: 짚은 곳은 사용자가 그린 네모 그대로(가림을 일부만 찾았어도 다 덮이게)
const coverRectOf = (f) => (f.source === 'mark' ? f.mark : f.rect);

function card(f) {
  const li = document.createElement('li');
  li.className = 'finding ' + f.level;
  const no = document.createElement('span'); no.className = 'no'; no.textContent = f.no;
  const h = document.createElement('h3'); h.textContent = f.title;
  const lv = document.createElement('span'); lv.className = 'lv'; lv.textContent = (f.source === 'mark' ? '짚은 곳 · ' : '') + LEVEL[f.level].name;
  li.append(no, h, lv);
  if (f.detail) { const p = document.createElement('p'); p.textContent = f.detail; li.appendChild(p); }
  if (f.note) { const p = document.createElement('p'); p.className = 'note'; p.textContent = f.note; li.appendChild(p); }
  if (f.zoom) li.appendChild(toCanvas(f.zoom.img));
  if (f.source === 'cover' && (f.level === 'weak' || f.level === 'read')) {
    // 사람이 보기에 가린 곳이 아니면 목록에서 뺀다(사진 무늬를 가림으로 잘못 본 경우)
    li.appendChild(smallBtn('가린 곳 아니에요', 'btn ghost small', () => removeFinding(f)));
  }
  if (f.source === 'mark') li.appendChild(smallBtn('짚은 곳 지우기', 'btn ghost small', () => removeFinding(f)));
  if (isFixable(f) || (f.level === 'reflect' && f.rect)) {
    const b = smallBtn('이 칸 완전히 덮기', 'btn danger small', () => { applyCover([coverRectOf(f)]); f.covered = true; b.replaceWith(coveredNote()); $('coverAll').disabled = !result.findings.some(isFixable); });
    li.appendChild(b);
  }
  return li;
}

function smallBtn(text, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = cls; b.textContent = text;
  b.addEventListener('click', fn);
  return b;
}

function sameSpot(p, q) {
  const x = Math.max(p.x, q.x), y = Math.max(p.y, q.y);
  const inter = Math.max(0, Math.min(p.x + p.w, q.x + q.w) - x) * Math.max(0, Math.min(p.y + p.h, q.y + q.h) - y);
  return inter >= 0.6 * Math.min(p.w * p.h, q.w * q.h);
}

function removeFinding(f) {
  if (f.markRef) marks = marks.filter((m) => m !== f.markRef);
  result.findings = result.findings.filter((x) => x !== f);
  orderFindings(result.findings);
  result.summary = summarize(result.findings);
  render();
}

// ---- 가린 곳 짚기 ----
function setMarking(on) {
  marking = on;
  const b = $('markMode');
  b.textContent = on ? '짚기 끝내기' : '가린 곳 짚기';
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.classList.toggle('on', on);
  $('view').classList.toggle('marking', on);
  $('markHint').textContent = on
    ? '가린 자리를 손가락(마우스)으로 끌어서 네모를 그리세요. 그리면 AI가 바로 읽어 봐요. 대충 그려도 돼요.'
    : "흐림·형광펜·펜으로 가린 곳은 '가린 곳 짚기'를 눌러 알려 주세요. AI가 그 자리가 읽히는지 봐요.";
  if (on) $('lens').hidden = true;
}

function toImg(e) {
  const b = $('view').getBoundingClientRect();
  const cl = (v, m) => Math.max(0, Math.min(m, v));
  return { x: cl(((e.clientX - b.left) / b.width) * work.width, work.width), y: cl(((e.clientY - b.top) / b.height) * work.height, work.height) };
}
function onDown(e) {
  if (!marking || !work || busy) return;
  e.preventDefault();
  try { $('view').setPointerCapture?.(e.pointerId); } catch { /* 캡처가 안 돼도 끌기는 된다(승인 #54에서 가짜 포인터로 겪음) */ }
  const p = toImg(e);
  drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
}
function onMove(e) {
  if (!drag) return;
  e.preventDefault();
  const p = toImg(e);
  drag.x1 = p.x; drag.y1 = p.y;
  drawView();
}
function onUp() {
  if (!drag) return;
  const d = drag; drag = null;
  const r = { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) };
  const min = Math.max(8, work.width / 150);
  if (r.w < min || r.h < min) { drawView(); $('markStatus').textContent = '조금 더 크게 끌어서 그려 보세요.'; return; }
  addMark({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) });
}

async function addMark(m) {
  busy = true; pending = m; drawView();
  const st = $('markStatus');
  st.textContent = 'AI가 짚은 곳을 읽어 보는 중…';
  try {
    if (enginesReady) { try { await enginesReady; } catch { /* 엔진 없이 */ } }
    const [f] = await checkMarks(work, [m], engines);
    if (!f) { st.textContent = '그 자리는 너무 작아요. 조금 크게 그려 보세요.'; return; }
    // 같은 자리를 다시 짚으면(작은 쪽의 60% 이상 겹침) 앞서 짚은 것을 새것으로 바꾼다 — 한 곳이 두 번 세어지지 않게
    const old = marks.filter((x) => sameSpot(x, m));
    if (old.length) {
      marks = marks.filter((x) => !old.includes(x));
      result.findings = result.findings.filter((x) => !old.includes(x.markRef));
    }
    f.markRef = m; marks.push(m);
    result.findings = mergeMarkFinding(result.findings, f);
    orderFindings(result.findings);
    result.summary = summarize(result.findings);
    pending = null;
    render();
    st.textContent = `${f.no}번 — ${f.title}` + (old.length ? ' (같은 자리를 다시 짚어서 앞의 것을 바꿨어요)' : '');
  } catch (e) {
    st.textContent = 'AI가 읽다가 멈췄어요: ' + (e.message || e);
  } finally { busy = false; pending = null; drawView(); }
}

async function onLensRead() {
  if (!lensRect) return;
  const msg = $('lensMsg');
  if (!engines.ocr.available) { msg.textContent = '글자 인식 엔진이 없어 읽어 볼 수 없어요.'; return; }
  msg.textContent = 'AI가 읽어 보는 중…';
  $('lensRead').disabled = true;
  try {
    const r = await readSpot(work, lensRect, engines.ocr);
    msg.textContent = r.message;
    msg.className = 'lens-msg ' + r.level;
  } finally { $('lensRead').disabled = false; }
}

function coveredNote() { const p = document.createElement('p'); p.className = 'covered'; p.textContent = '덮었어요. "다시 점검"으로 확인해 보세요.'; return p; }

function coverAll() {
  const fs = result.findings.filter(isFixable);
  applyCover(fs.map(coverRectOf));
  fs.forEach((f) => { f.covered = true; });
  render();
  const h = $('headline');
  h.textContent = `위험한 칸 ${fs.length}군데를 덮었어요. "다시 점검"으로 확인하고 저장하세요.`;
  h.className = 'headline good';
}

function applyCover(rects) {
  work = coverRegions(work, rects);
  changed = true;
  drawView();
  prepareSave();
}

// 저장 링크 비우기: 새 사진을 고르면 앞 사진의 저장 링크가 남지 않게 한다.
// saveSeq: 앞 사진의 toBlob이 늦게 끝나 새 사진의 링크를 덮어쓰지 않게 한다
let saveSeq = 0;
function clearSave() {
  const a = $('save');
  saveSeq++;
  a.hidden = true;
  if (a.href) URL.revokeObjectURL(a.href);
  a.removeAttribute('href');
}

// 저장: 새로 그린 그림이라 위치 같은 숨은 정보(EXIF)가 빠진다
function prepareSave() {
  const a = $('save');
  const need = changed || !!exif?.gps;
  if (!need) { clearSave(); return; }
  const seq = ++saveSeq;
  a.hidden = false;
  a.textContent = changed ? '고친 사진 저장' : '숨은 정보 지운 사진 저장';
  const c = toCanvas(work);
  c.toBlob((b) => {
    if (seq !== saveSeq) return;
    if (a.href) URL.revokeObjectURL(a.href);
    a.href = URL.createObjectURL(b);
  }, 'image/jpeg', 0.92);
}

function toCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

let baseCanvas = null, baseFor = null;
function drawView() {
  if (!work) return;
  const v = $('view');
  const scale = Math.min(1, 1400 / work.width);
  v.width = Math.round(work.width * scale); v.height = Math.round(work.height * scale);
  const ctx = v.getContext('2d');
  if (baseFor !== work) { baseCanvas = toCanvas(work); baseFor = work; } // 끌 때마다 그림 전체를 다시 만들지 않게
  ctx.drawImage(baseCanvas, 0, 0, v.width, v.height);
  const lw = Math.max(2, Math.round(v.width / 300));
  const sc = (r) => ({ x: r.x * scale, y: r.y * scale, w: r.w * scale, h: r.h * scale });
  for (const f of result?.findings || []) {
    if (!f.rect) continue;
    const col = f.covered ? LEVEL.safe.color : LEVEL[f.level].color;
    const r = sc(coverRectOf(f));
    ctx.lineWidth = lw; ctx.strokeStyle = col;
    ctx.setLineDash(f.source === 'mark' ? [lw * 3, lw * 2] : []);
    ctx.strokeRect(r.x - lw, r.y - lw, r.w + 2 * lw, r.h + 2 * lw);
    ctx.setLineDash([]);
    const rad = Math.max(10, Math.round(v.width / 60));
    const cx = Math.max(rad, r.x - lw), cy = Math.max(rad, r.y - lw);
    ctx.fillStyle = col; ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `700 ${Math.round(rad * 1.2)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(f.no), cx, cy + 1);
  }
  const live = drag ? { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) } : pending;
  if (live) {
    const r = sc(live);
    ctx.lineWidth = lw; ctx.strokeStyle = LEVEL.reflect.color; ctx.setLineDash([lw * 3, lw * 2]);
    ctx.fillStyle = 'rgba(26,115,232,0.12)'; ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x, r.y, r.w, r.h); ctx.setLineDash([]);
  }
}

function onTapView(e) {
  if (!work || marking) return;
  const v = $('view');
  const b = v.getBoundingClientRect();
  const x = ((e.clientX - b.left) / b.width) * work.width, y = ((e.clientY - b.top) / b.height) * work.height;
  const size = Math.max(60, Math.round(Math.min(work.width, work.height) / 6));
  const m = magnifier(work, x, y, size);
  lensRect = m.rect;
  const lv = $('lensView');
  const c = toCanvas(m.img);
  lv.width = c.width; lv.height = c.height;
  lv.getContext('2d').drawImage(c, 0, 0);
  $('lensMsg').textContent = ''; $('lensMsg').className = 'lens-msg';
  $('lens').hidden = false;
  $('lens').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
