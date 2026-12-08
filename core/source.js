// 화면 캡처인지, 카메라로 찍은 사진인지 가늠한다(순수 JS, 네트워크 없음).
// 쓰는 곳: 물체 찾기(EfficientDet-Lite0)는 휴대폰·웹 화면 캡처 전체를 '휴대폰·노트북·TV 화면'으로 보곤 한다. 캡처 안에는 사진 속 기기가 없으므로
// 캡처이면 '기기 화면' 칸을 만들지 않는다(사용자 2026-12-07: "모바일이나 웹 화면이라고 판단이 되면 무조건 사진에 휴대폰이나 노트북이 있는 것처럼
// 모든 화면을 가리라고 판정 … 모바일을 캡쳐한 거나 웹을 캡쳐한 것인지 판단하도록").
// 가늠하는 법(앞에서 정해지면 끝):
//  1) 파일에 카메라 노출 정보(EXIF 노출 시간·조리개·ISO·초점 거리 중 2개 이상)가 있으면 사진
//  2) 파일 이름에 'Screenshot'·'스크린샷'·'캡처'가 있으면 캡처
//  3) 옆·아래 화소와 색이 똑같은 화소의 비율(flat). 캡처는 단색 바탕·글자라 높고, 사진은 센서 잡음 때문에 낮다.
//     잰 값(2026-12-07, 앱처럼 긴 변 2600px로 줄인 뒤): 화면 캡처·화면 그림 25장 0.47~0.97(사진이 크게 든 결과 화면 캡처 0.47~0.70,
//     메신저처럼 줄여 JPEG로 다시 저장한 캡처 0.78), 실제 사진 16장 0.002~0.14(스캔한 졸업장 1장만 0.61),
//     실제 사진에 지어낸 문서를 붙인 반실제 22장 0.06~0.34, 지어낸 문서 사진 4장 0.03~0.26.
//     → 0.45 이상이면 캡처. PNG는 사진으로 잘 쓰지 않으므로 0.25 이상이면 캡처.
//     단, 같은 색 화소 가운데 가장 많은 3색의 몫(top3)이 0.75 이상이어야 한다(독립 검토 2026-12-07: 밝기를 확 낮춘 어두운 사진은
//     이웃 화소가 같은 값이 되기 쉬워 같은 색 비율이 0.33~0.89까지 오르지만, 그 색이 여러 회색 단계에 흩어진다).
//     잰 값(카메라 정보 없는 사진을 메모리 안에서 어둡게 해 JPEG로 다시 누름): 어두운 사진 84장 top3 0.08~0.61(스캔한 졸업장만 0.98),
//     같은 색 비율 0.45 이상인 화면 캡처·화면 그림 40장 top3 0.865~1.0.
//  스캔한 문서·그림도 캡처로 보지만, 그 안에도 사진 속 기기가 없으니 상관없다.
//  밝게 날아간 종이 문서 사진도 캡처로 볼 수 있다(흰 바탕 웹 화면 캡처와 구별이 안 됨, 지어낸 문서 사진 4장 중 4장). 종이 문서 사진에도 사진 속 기기는 드물다.
export const FLAT_CAPTURE = 0.45;
export const FLAT_CAPTURE_PNG = 0.25;
export const TOP3_CAPTURE = 0.75;
const CAPTURE_NAME = /screen[ _-]?shot|screen[ _-]?capture|스크린\s?샷|화면\s?캡[처쳐]|캡[처쳐]|capture/i;

// 옆·아래 화소와 RGB가 똑같은 화소의 비율(flat)과, 그 화소들 가운데 가장 많은 3색의 몫(top3). 큰 그림은 고르게 건너뛰며 약 25만 곳만 본다.
export function flatStats(img) {
  const { width: w, height: h, data: d } = img;
  if (w < 2 || h < 2) return { flat: 0, top3: 0 };
  const st = Math.max(1, Math.round(Math.sqrt((w * h) / 250000)));
  let n = 0, flat = 0;
  const cols = new Map();
  for (let y = 0; y + 1 < h; y += st) {
    for (let x = 0; x + 1 < w; x += st) {
      const i = (y * w + x) * 4, r = i + 4, b = i + w * 4;
      n++;
      if (d[i] === d[r] && d[i + 1] === d[r + 1] && d[i + 2] === d[r + 2] && d[i] === d[b] && d[i + 1] === d[b + 1] && d[i + 2] === d[b + 2]) {
        flat++;
        const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
        cols.set(k, (cols.get(k) || 0) + 1);
      }
    }
  }
  const top3 = flat ? [...cols.values()].sort((a, c) => c - a).slice(0, 3).reduce((s, v) => s + v, 0) / flat : 0;
  return { flat: n ? flat / n : 0, top3 };
}
export function flatShare(img) {
  return flatStats(img).flat;
}

// { capture, why: 'camera'|'name'|'flat', flat, top3 }
export function judgeSource(img, { name = '', format = '', camera = false } = {}) {
  if (camera) return { capture: false, why: 'camera', flat: null, top3: null };
  if (name && CAPTURE_NAME.test(name)) return { capture: true, why: 'name', flat: null, top3: null };
  const { flat, top3 } = flatStats(img);
  const capture = (flat >= FLAT_CAPTURE || (format === 'png' && flat >= FLAT_CAPTURE_PNG)) && top3 >= TOP3_CAPTURE;
  return { capture, why: 'flat', flat: +flat.toFixed(3), top3: +top3.toFixed(3) };
}
