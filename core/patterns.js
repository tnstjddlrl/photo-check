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

// 이름표 뒤에 이름이 아닌 말이 오는 경우를 뺀다(2026-12-07, 독립 검토 반영):
//  - 다른 칸 이름·표 머리글('받는 분 번호 010-…', '성명 생년월일 주소', '이름 나이 성별', '받는분 통장표시')
//  - 화면 단추·안내('이름 확인', '이름 설정', '이름 숨기기', '이름 을 입력')
//  - 이름표가 겹친 줄('신청인 성명: 홍길동' → '성명'은 이름이 아님, findPatterns가 그 자리부터 다시 찾음)
//  낱말이 이름 앞부분과 겹치면 안 된다('정보람'은 이름): 낱말 뒤가 끝·조사·'하다' 꼴이거나 다른 낱말일 때만 뺀다.
//  이·가·도·은·만은 성씨이기도 해서('이수진', '도민준', '은하늘') 뒤에 빈칸과 위 낱말이 올 때만('이 없음') 조사로 본다.
const NAME_STOP = '성명|이름|성함|고객명|예금주|수취인|받는|보내는|신청인|보호자|환자명|학생명|생년월일|생년|생일|학번|사번|사원번호|회원번호|고객번호|학생번호|수험번호|' +
  '입력|확인|변경|수정|조회|등록|없음|미상|기재|작성|선택|검색|정보|표시|적기|쓰기|입니다|보기|바꾸기|안내|순서|순으로|란|칸|번호|주소|연락처|전화|휴대|핸드폰|' +
  '계좌|통장|은행|서명|날인|날짜|일자|기간|직위|직급|직책|직업|회사|소속|부서|학과|학년|성별|나이|연령|국적|주민|이메일|메일|우편|금액|관계|코드|아이디|비고|' +
  '설정|편집|공개|숨기기|숨김|삭제|추가|저장|복사|정렬|모름|짓기|붙이기|한글|한자|영문';
const NOT_NAME_WORD = new RegExp(`^(?:${NAME_STOP})+(?:(?![가-힣])|하|해|한|할|합|함|되|된|됨|됩|을|를|이|가|은|는|과|와|의|에|도|만|으|및)`);
const NOT_NAME_PARTICLE = /^(?:을|를|는|과|와|의|에|및)(?:\s|$)/;
function notName(raw) {
  const v = raw.trim();
  if (NOT_NAME_PARTICLE.test(v)) return true;
  const sp = v.match(/^(?:이|가|도|은|만)\s+(.+)$/);
  if (sp && NOT_NAME_WORD.test(sp[1].replace(/\s/g, ''))) return true;
  return NOT_NAME_WORD.test(v.replace(/\s/g, '')) || NOT_NAME_WORD.test(v.split(/\s+/)[0]);
}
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
  // 이름표가 붙은 값: 성명·생년월일·학번·고객번호처럼 앞에 이름표가 있을 때만 본다(이름 자체는 꼴로 알 수 없음).
  // 이름표와 값 사이에 ':'(글자 인식이 ';'로 읽기도 함)이나 빈칸이 있어야 한다('성명서를'처럼 붙은 말은 아님). 이미 일부 가린 값(권*성)은 보지 않는다.
  // value: 값만 가리키는 묶음 번호(화면 상자를 값에만 그림). 사용자 실제 성적증명서 사진에서 못 찾음(2026-12-07) → 더함.
  {
    type: 'name', label: '이름 꼴', value: 2,
    re: /(?<![가-힣])(성\s?명|이\s?름|성\s?함|고\s?객\s?명|예\s?금\s?주|수\s?취\s?인|받는\s?(?:분|사람|이)|보내는\s?(?:분|사람|이)|신\s?청\s?인|보\s?호\s?자|환\s?자\s?명|학\s?생\s?명)(?:\s*[(（]?\s*(?:한\s?글|한\s?자)\s*[)）]?)?(?:\s*[:：;]\s*|\s+)([가-힣](?:\s?[가-힣]){1,3})(?![가-힣*○●])/dg,
    check: (m) => (notName(m[2]) ? 0 : 0.8),
  },
  {
    type: 'birth', label: '생년월일 꼴', value: 2,
    re: /(?<![가-힣])(생\s?년\s?월\s?일|생\s?일)(?:\s*[:：;]\s*|\s+)((?:19|20)\d{2}\s?(?:년|[.\-/])\s?\d{1,2}\s?(?:월|[.\-/])\s?\d{1,2}(?:\s?일)?|\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{6}(?!\d))/dg,
    check: () => 0.85,
  },
  {
    type: 'id', label: '번호 꼴', value: 2, labelOf: (m) => `${m[1].replace(/\s/g, '')} 꼴`,
    re: /(?<![가-힣])(학\s?번|수\s?험\s?번\s?호|사\s?번|사\s?원\s?번\s?호|회\s?원\s?번\s?호|고\s?객\s?번\s?호|학\s?생\s?번\s?호|여\s?권\s?번\s?호|면\s?허\s?번\s?호|환\s?자\s?번\s?호|계\s?약\s?번\s?호|가\s?입\s?자\s?번\s?호)(?:\s*[:：;]\s*|\s+)([A-Z]{0,2}\d[\d-]{4,20}\d)(?!\d)/dg,
    check: (m) => (digitsOf(m[2]).length >= 6 ? 0.9 : 0),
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
export function findPatterns(rawText, { labeled = true } = {}) {
  const text = normalizeOcrText(rawText);
  const hits = [];
  for (const rule of RULES) {
    if (!labeled && LABELED.has(rule.type)) continue;
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      const conf = rule.check(m, text);
      const [st, en] = rule.value ? m.indices[rule.value] : [m.index, m.index + m[0].length];
      const val = text.slice(st, en);
      if (conf > 0) hits.push({ type: rule.type, label: rule.labelOf ? rule.labelOf(m) : rule.label, start: st, end: en, value: val.trim(), digits: digitsOf(val).length, confidence: conf });
      // 이름표가 붙은 값을 버렸으면 값 자리부터 다시 찾는다('신청인 성명: 홍길동'에서 '성명'을 버린 뒤 '성명: 홍길동'을 찾게)
      else if (rule.value) rule.re.lastIndex = st;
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
    case 'name': return v.replace(/\s/g, '').replace(/^(.)(.*)$/, (s, a, b) => a + '*'.repeat(b.length));
    case 'birth': return v.replace(/\d/g, '*');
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
  // 가린 칸 판정은 번호 꼴만 본다: 이름표가 붙은 값(이름·생년월일·학번 등)은 '안 가린 정보' 찾기에만 쓴다
  // (넓게 짚은 네모에 이름표가 함께 들어가 잡글자를 이름으로 읽으면 '읽힘'이 될 수 있어서)
  const patterns = findPatterns(text, { labeled: false });
  return { digits, letters, patterns, text };
}

const LABELED = new Set(['name', 'birth', 'id']);
export const EXPECTED_DIGITS = { phone: 11, rrn: 13, card: 16 };
