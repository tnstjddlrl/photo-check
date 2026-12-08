// 사진 파일 속 숨은 정보(EXIF) 읽기: 찍은 곳(GPS)·찍은 때·기기·카메라 노출 정보가 있는지. JPEG만 본다(PNG·HEIC 등은 { format } 만).
// 그림 계산이 아니라 파일에 적힌 값을 그대로 읽으므로 '있다/없다'는 틀리지 않는다.
// 위치 값은 화면에 숫자로 보여 주지 않는다(있다는 것만 알림). 네트워크를 쓰지 않는다.
const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

export function readExif(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const out = { format: sniff(u8), gps: false, time: null, device: null, camera: false };
  if (out.format !== 'jpeg') return out;
  try {
    const tiff = findTiff(u8);
    if (tiff < 0) return out;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const le = dv.getUint16(tiff) === 0x4949;
    const g16 = (o) => dv.getUint16(o, le), g32 = (o) => dv.getUint32(o, le);
    if (g16(tiff + 2) !== 42) return out;
    const end = u8.byteLength;
    const ifd = (off) => {
      const at = tiff + off;
      if (off < 8 || at + 2 > end) return new Map();
      const n = g16(at), m = new Map();
      for (let i = 0; i < n && i < 512; i++) {
        const e = at + 2 + i * 12;
        if (e + 12 > end) break;
        const tag = g16(e), type = g16(e + 2), count = g32(e + 4);
        const size = (SIZE[type] || 0) * count;
        const vo = size <= 4 ? e + 8 : tiff + g32(e + 8);
        if (!SIZE[type] || vo + size > end || count > 4096) continue;
        m.set(tag, { type, count, vo });
      }
      return m;
    };
    const ascii = (v) => (v ? new TextDecoder('latin1').decode(u8.subarray(v.vo, v.vo + v.count)).replace(/\0[\s\S]*$/, '').trim() : '');
    const long = (v) => (v ? (v.type === 3 ? g16(v.vo) : g32(v.vo)) : 0);
    const rats = (v) => { const a = []; if (v && v.type === 5) for (let i = 0; i < v.count; i++) { const d = g32(v.vo + i * 8 + 4); a.push(d ? g32(v.vo + i * 8) / d : 0); } return a; };
    const i0 = ifd(g32(tiff + 4));
    const make = ascii(i0.get(0x010f)), model = ascii(i0.get(0x0110));
    out.device = (make && model && !model.toLowerCase().includes(make.toLowerCase()) ? `${make} ${model}` : model || make) || null;
    const ex = i0.has(0x8769) ? ifd(long(i0.get(0x8769))) : new Map();
    out.time = ascii(ex.get(0x9003)) || ascii(i0.get(0x0132)) || null;
    // 카메라로 찍은 사진: 노출 시간·조리개·ISO·초점 거리 중 2개 이상(화면 캡처에는 없음, source.js)
    out.camera = [0x829a, 0x829d, 0x8827, 0x920a].filter((t) => ex.has(t)).length >= 2;
    if (i0.has(0x8825)) {
      const gp = ifd(long(i0.get(0x8825)));
      const lat = rats(gp.get(0x0002)), lon = rats(gp.get(0x0004));
      // 값이 있고 0,0이 아니어야 '위치가 들어 있다'
      out.gps = lat.length === 3 && lon.length === 3 && (lat.some((x) => x) || lon.some((x) => x));
    }
  } catch { /* 깨진 EXIF는 없는 것으로 */ }
  return out;
}

function sniff(u8) {
  if (u8[0] === 0xff && u8[1] === 0xd8) return 'jpeg';
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return 'png';
  if (u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) return 'heif';
  return 'other';
}

// JPEG 조각들 중 APP1 "Exif\0\0" → TIFF 머리 위치(없으면 -1)
function findTiff(u8) {
  let p = 2;
  while (p + 4 <= u8.length) {
    if (u8[p] !== 0xff) return -1;
    const mk = u8[p + 1];
    if (mk === 0xd8 || (mk >= 0xd0 && mk <= 0xd7) || mk === 0x01) { p += 2; continue; }
    if (mk === 0xda || mk === 0xd9) return -1; // 그림 데이터 시작: 더 없음
    const len = (u8[p + 2] << 8) | u8[p + 3];
    if (len < 2) return -1;
    if (mk === 0xe1 && len >= 16 && u8[p + 4] === 0x45 && u8[p + 5] === 0x78 && u8[p + 6] === 0x69 && u8[p + 7] === 0x66 && u8[p + 8] === 0 && u8[p + 9] === 0) return p + 10;
    p += 2 + len;
  }
  return -1;
}
