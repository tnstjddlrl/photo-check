// 패턴 판정(순수 JS). 글자 인식 결과에서 개인정보 '꼴'을 찾는다. 실제 값이 맞는지(실존 번호인지)는 보지 않는다.
// 화면에는 찾은 값을 그대로 크게 보여 주지 않고, 종류·자리 수·일부만 남긴 꼴(mask)로만 보여 준다.

// 글자 인식이 숫자를 자주 헷갈리는 글자 → 숫자 (숫자 사이에 끼어 있을 때만 바꾼다)
const LOOKALIKE = { O: '0', o: '0', D: '0', Q: '0', I: '1', l: '1', '|': '1', i: '1', '!': '1', Z: '2', z: '2', S: '5', s: '5', B: '8', G: '6', b: '6', g: '9', q: '9', T: '7' };
const DASHES = /[‐‑‒–—―−ー一~_]/g;

export function normalizeOcrText(s) {
  if (!s) return '';
  let t = String(s).normalize('NFKC').replace(DASHES, '-').replace(/[·•]/g, '.');
  // 숫자 덩어리 안의 헷갈리는 글자 바꾸기: 숫자·헷갈리는 글자·구분자만으로 된 덩어리(앞뒤가 영문자가 아님)이고
  // 진짜 숫자가 4개 이상일 때만 바꾼다(영어 단어·메일 주소는 건드리지 않음)
  t = t.replace(/(?<![A-Za-z])[0-9OoDQIl|i!ZzSsBGbgqT](?:[0-9OoDQIl|i!ZzSsBGbgqT]|[-. ](?=[0-9OoDQIl|i!ZzSsBGbgqT])){3,}(?![A-Za-z])/g, (tok) => {
    if ((tok.match(/\d/g) || []).length < 4) return tok;
    return tok.replace(/[OoDQIl|i!ZzSsBGbgqT]/g, (c) => LOOKALIKE[c]);
  });
  // 숫자 묶음 사이의 빈칸·점 → 하이픈으로 보지 않고 그대로 두되, 연속 빈칸은 하나로
  return t.replace(/[ \t]+/g, ' ').trim();
}

function digitsOf(s) { return (s.match(/\d/g) || []).join(''); }

const BANK = /(은행|뱅크|농협|신협|새마을|우체국|카카오|토스|국민|신한|우리|하나|기업|수협|씨티|SC제일|부산|대구|경남|광주|전북|제주|케이)/;
const INVOICE_KW = /(송장|운송장|등기|택배|배송|tracking)/i;

// 각 규칙: type, re(전역), check(match) → 통과하면 신뢰도(0~1), 아니면 0
const RULES = [
  {
    type: 'rrn', label: '주민등록번호 꼴',
    re: /(?<!\d)(\d{2})(\d{2})(\d{2})\s?-\s?([1-8*])([\d*]{6})(?!\d)/g,
    check: (m) => {
      const mm = +m[2], dd = +m[3];
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return 0;
      return m[5].includes('*') ? 0.6 : 0.95;
    },
  },
  {
    type: 'card', label: '카드번호 꼴',
    re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4})[ -]?(\d{4})(?!\d)/g,
    check: (m) => (luhn(m[1] + m[2] + m[3] + m[4]) ? 0.9 : 0),
  },
  {
    type: 'phone', label: '휴대전화번호 꼴',
    re: /(?<!\d)(01[016789])\s?[-.)]?\s?(\d{3,4})\s?[-.]?\s?(\d{4})(?!\d)/g,
    check: (m) => 0.95,
  },
  {
    type: 'phone', label: '전화번호 꼴',
    re: /(?<!\d)(0(?:2|3[1-3]|4[1-4]|5[0-5]|6[1-4]|70|50\d))\s?[-.)]\s?(\d{3,4})\s?[-.]\s?(\d{4})(?!\d)/g,
    check: () => 0.85,
  },
  {
    type: 'account', label: '계좌번호 꼴',
    re: /(?<!\d)(\d{2,6})-(\d{2,6})-(\d{2,7})(?:-(\d{1,3}))?(?!\d)/g,
    check: (m, text) => {
      const n = digitsOf(m[0]).length;
      if (n < 10 || n > 14) return 0;
      const before = text.slice(Math.max(0, m.index - 14), m.index);
      if (INVOICE_KW.test(before)) return 0; // 송장 규칙이 맡음
      return BANK.test(before) || /계좌|입금/.test(before) ? 0.95 : 0.6;
    },
  },
  {
    type: 'invoice', label: '송장번호 꼴',
    re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4,5})(?!\d)/g,
    check: (m, text) => {
      const before = text.slice(Math.max(0, m.index - 14), m.index);
      if (BANK.test(before) || /계좌|입금/.test(before)) return 0;
      return INVOICE_KW.test(before) ? 0.95 : 0.55;
    },
  },
  {
    type: 'email', label: '메일 주소 꼴',
    re: /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    check: () => 0.95,
  },
  {
    type: 'address', label: '주소 꼴',
    re: /([가-힣]{1,6}(?:시|도))?\s?[가-힣0-9]{1,8}(?:구|군)\s?[가-힣0-9]{1,10}(?:로|길)\s?\d{1,4}(?:-\d{1,4})?|[가-힣0-9]{1,8}(?:동|읍|면|리)\s?\d{1,4}(?:-\d{1,4})?(?:번지)?|\d{1,4}\s?동\s?\d{1,4}\s?호/g,
    check: (m) => (/\d/.test(m[0]) ? 0.8 : 0),
  },
  {
    type: 'plate', label: '자동차 번호판 꼴',
    re: /(?<![\d가-힣])(\d{2,3})\s?([가-힣])\s?(\d{4})(?!\d)/g,
    check: (m) => ('가나다라마거너더러머버서어저고노도로모보소오조구누두루무부수우주아바사자배허하호육해공국합'.includes(m[2]) ? 0.85 : 0),
  },
];

export function luhn(num) {
  let sum = 0, alt = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = +num[i];
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return sum % 10 === 0;
}

// 텍스트에서 개인정보 꼴 찾기. 겹치면 신뢰도 높은 것 하나만.
export function findPatterns(rawText) {
  const text = normalizeOcrText(rawText);
  const hits = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      const conf = rule.check(m, text);
      if (conf > 0) hits.push({ type: rule.type, label: rule.label, start: m.index, end: m.index + m[0].length, value: m[0].trim(), digits: digitsOf(m[0]).length, confidence: conf });
      if (m[0].length === 0) rule.re.lastIndex++;
    }
  }
  hits.sort((a, b) => b.confidence - a.confidence || (b.end - b.start) - (a.end - a.start));
  const out = [];
  for (const h of hits) if (!out.some((o) => h.start < o.end && o.start < h.end)) out.push(h);
  return out.sort((a, b) => a.start - b.start);
}

// 화면용: 값 전체를 다시 크게 보여 주지 않는다. 숫자는 앞 3자리(휴대폰 010 등 흔한 앞자리)와 끝 2자리만 남긴다.
export function maskValue(hit) {
  const v = hit.value;
  switch (hit.type) {
    case 'rrn': return v.replace(/\d/g, '*');
    case 'email': {
      const [u, d] = v.split('@');
      return u.slice(0, 1) + '*'.repeat(Math.max(2, u.length - 1)) + '@' + d.replace(/^[^.]+/, (s) => s[0] + '*'.repeat(Math.max(1, s.length - 1)));
    }
    case 'address': return v.replace(/\d/g, '*').replace(/([가-힣]{2,})(로|길)/, (s, a, b) => a[0] + '*'.repeat(a.length - 1) + b);
    case 'plate': return v.replace(/\d(?=\d{2})/g, '*');
    default: {
      let seen = 0;
      const total = hit.digits;
      return v.replace(/\d/g, (c) => { seen++; return (hit.type === 'phone' && seen <= 3) || seen > total - 2 ? c : '*'; });
    }
  }
}

// 가린 칸에서 읽은 글자 요약: "숫자 11개", 패턴 종류
export function summarizeRead(rawText) {
  const text = normalizeOcrText(rawText);
  const digits = digitsOf(text).length;
  const letters = (text.match(/[A-Za-z가-힣]/g) || []).length;
  const patterns = findPatterns(text);
  return { digits, letters, patterns, text };
}

export const EXPECTED_DIGITS = { phone: 11, rrn: 13, card: 16 };
