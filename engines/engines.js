// AI 엔진 어댑터(브라우저). 모든 파일은 같은 출처의 ./vendor/ 에서만 읽는다(외부 CDN 없음).
// 지금(1단계)은 vendor 파일이 없어 '엔진 없음'으로 돈다. 승인 #47로 파일을 받은 뒤
// build.mjs가 vendor/manifest.json에 실제 파일 경로를 적고, 아래 어댑터가 그 경로로 엔진을 띄운다.
// 호출 모양은 받은 패키지의 타입 파일로 맞췄다: tesseract.js 7.0.0 src/index.d.ts, @mediapipe/tasks-vision 1.3.0 vision.d.ts.
// 주의: Tesseract 작업자(worker) 안에서는 상대 경로가 작업자 파일 기준으로 풀리므로 모든 경로를 페이지 기준 절대 주소로 바꿔 넘긴다.

export function nullEngines(reason = '엔진 파일 없음') {
  return {
    ocr: { available: false, reason },
    faceLandmarks: { available: false, reason },
    objects: { available: false, reason },
  };
}

// 바깥 주소로는 아무것도 보내지 않게 fetch를 한 번 더 막는다(CSP와 별개, 호스팅에서 헤더가 빠져도 지키도록).
// MediaPipe tasks-vision 1.3.0은 1분마다 사용 기록을 구글 주소(odml.pa.googleapis.com, /v1/log)로 보내려 한다(끄는 설정 없음).
// 막으면 그 기록기는 실패로 보고 스스로 멈춘다(번들의 send가 오류를 잡아 처리함, 승인 #54 브라우저 확인에서 발견).
export function blockOutsideFetch(g = globalThis) {
  if (g.__outsideBlocked || typeof g.fetch !== 'function' || !g.location) return;
  const nativeFetch = g.fetch.bind(g);
  g.fetch = (input, init) => {
    let url;
    try { url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, g.location.href); } catch { return nativeFetch(input, init); }
    if (url.protocol === 'blob:' || url.protocol === 'data:' || url.origin === g.location.origin) return nativeFetch(input, init);
    return Promise.reject(new TypeError('바깥 주소 요청을 막았어요'));
  };
  g.__outsideBlocked = true;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = resolve; s.onerror = () => reject(new Error('스크립트를 못 읽음: ' + src));
    document.head.appendChild(s);
  });
}

function grayToCanvas(g) {
  const c = document.createElement('canvas');
  c.width = g.width; c.height = g.height;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(g.width, g.height);
  for (let i = 0; i < g.data.length; i++) { const v = g.data[i]; id.data[i * 4] = v; id.data[i * 4 + 1] = v; id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
  ctx.putImageData(id, 0, 0);
  return c;
}

function rgbaToImageData(img) {
  return new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
}

// Tesseract.js 결과를 공통 모양으로: { text, confidence, lines:[{text, words:[{text, confidence, bbox}]}] }
export function normalizeTesseract(data) {
  let lines = data.lines;
  if (!lines && data.blocks) {
    lines = [];
    for (const b of data.blocks) for (const p of b.paragraphs || []) for (const l of p.lines || []) lines.push(l);
  }
  return {
    text: data.text || '',
    confidence: data.confidence ?? 0,
    lines: (lines || []).map((l) => ({ text: l.text, words: (l.words || []).map((w) => ({ text: w.text, confidence: w.confidence, bbox: w.bbox })) })),
  };
}

const abs = (p) => new URL(p, document.baseURI).href;

async function makeTesseract(m, base, onProgress) {
  await loadScript(abs(base + m.script));
  const T = globalThis.Tesseract;
  if (!T) throw new Error('Tesseract 전역 객체 없음');
  // OEM 1 = LSTM만(신경망). 그래서 *-lstm 코어와 4.0.0_best_int 글자 데이터를 쓴다.
  const worker = await T.createWorker(m.langs || 'kor+eng', 1, {
    workerPath: abs(base + m.worker),
    corePath: abs(base + m.core),
    langPath: abs(base + m.langPath),
    workerBlobURL: false,
    gzip: m.gzip !== false,
    cacheMethod: 'none',
    logger: (x) => onProgress?.('ocr', x),
  });
  let last = '';
  return {
    available: true,
    name: `Tesseract.js ${m.version || ''} (${m.langs || 'kor+eng'})`,
    async recognize(gray, { mode = 'block', digitsOnly = false } = {}) {
      const key = mode + digitsOnly;
      if (key !== last) {
        await worker.setParameters({ tessedit_pageseg_mode: ({ line: '7', block: '3', uniform: '6', sparse: '11' })[mode] || '3', tessedit_char_whitelist: digitsOnly ? '0123456789-' : '' });
        last = key;
      }
      const { data } = await worker.recognize(grayToCanvas(gray), {}, { text: true, blocks: true });
      return normalizeTesseract(data);
    },
  };
}

async function makeMediapipe(m, base) {
  const vision = await import(abs(base + m.bundle));
  const fileset = await vision.FilesetResolver.forVisionTasks(abs(base + m.wasmDir));
  const out = {};
  if (m.faceModel) {
    const face = await vision.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: abs(base + m.faceModel), delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 4,
    });
    out.faceLandmarks = {
      available: true, name: 'MediaPipe Face Landmarker',
      async detect(img) {
        const r = face.detect(rgbaToImageData(img));
        return (r.faceLandmarks || []).map((pts) => ({ points: pts.map((p) => ({ x: p.x * img.width, y: p.y * img.height })) }));
      },
    };
  }
  if (m.objectModel) {
    const det = await vision.ObjectDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: abs(base + m.objectModel), delegate: 'CPU' }, runningMode: 'IMAGE', scoreThreshold: 0.3, maxResults: 20,
    });
    out.objects = {
      available: true, name: 'MediaPipe Object Detector (EfficientDet-Lite0)',
      async detect(img) {
        const r = det.detect(rgbaToImageData(img));
        return (r.detections || []).map((d) => ({
          label: d.categories?.[0]?.categoryName, score: d.categories?.[0]?.score,
          box: { x: d.boundingBox.originX, y: d.boundingBox.originY, w: d.boundingBox.width, h: d.boundingBox.height },
        }));
      },
    };
  }
  return out;
}

// 페이지를 열 때 한 번 부른다(그 뒤엔 와이파이를 꺼도 메모리에 올라간 엔진으로 돈다)
export async function loadBrowserEngines({ base = './vendor/', onProgress } = {}) {
  blockOutsideFetch();
  const engines = nullEngines();
  let manifest = null;
  try {
    const res = await fetch(base + 'manifest.json', { cache: 'no-store' });
    manifest = await res.json();
  } catch {
    return { engines: nullEngines('엔진 목록(vendor/manifest.json)을 못 읽음'), status: '엔진 없음' };
  }
  const status = [];
  if (manifest.tesseract) {
    try { engines.ocr = await makeTesseract(manifest.tesseract, base, onProgress); status.push('글자 인식 준비 끝'); }
    catch (e) { engines.ocr = { available: false, reason: String(e.message || e) }; status.push('글자 인식 실패'); }
  } else engines.ocr = { available: false, reason: manifest.note || '글자 인식 파일 없음' };
  if (manifest.mediapipe) {
    try { Object.assign(engines, await makeMediapipe(manifest.mediapipe, base)); status.push('얼굴·물체 찾기 준비 끝'); }
    catch (e) { engines.faceLandmarks = engines.objects = { available: false, reason: String(e.message || e) }; status.push('얼굴·물체 찾기 실패'); }
  } else engines.faceLandmarks = engines.objects = { available: false, reason: manifest.note || '얼굴·물체 파일 없음' };
  return { engines, status: status.join(' · ') || '엔진 없음' };
}
