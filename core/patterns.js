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
const ACCOUNT_KW = /계좌|입금|예금주|송금/;
// ctx: 사진 전체 읽기에서 한 줄씩 찾을 때 앞뒤 줄 글자({ before, after }). 글자 인식이 '…1234567 예시뱅'과 '뱅크 홍길동'처럼
// 은행 이름을 다른 줄로 떼어 읽기도 해서(지어낸 채팅 캡처, 2026-12-07) 은행 낱말만은 이웃 줄까지 본다. 번호 꼴 자체는 그 줄에서만 찾는다.
function nearBank(text, start, end, ctx = null, before = 14, after = 12) {
  const b = ((ctx?.before ? ctx.before + '\n' : '') + text.slice(0, start)).slice(-before).replace(/\s/g, '');
  const a = (text.slice(end) + (ctx?.after ? '\n' + ctx.after : '')).slice(0, after).replace(/\s/g, '');
  return { before: BANK.test(b) || ACCOUNT_KW.test(b), after: BANK.test(a) || ACCOUNT_KW.test(a) };
}
// 계좌번호 앞뒤 '은행 이름 + 예금주'에서 예금주로 볼 이름: 흔한 성씨로 시작하는 2~4글자이고, 이체 안내 말이나 흔한 낱말이 아님
// (독립 검토 2026-12-07: '지금 보냈어', '모임통장', '정말 고마워', '우체국 소포'를 이름으로 봄 → 이름 뒤에 다른 낱말이 이어지면 빼고, 아래 말로 시작하면 뺌)
const SURNAME = '김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예경봉사부';
const HOLDER_STOP = /^(?:이체|이에요|이예요|이고|이며|이랑|입니다|예요|예금|주세요|부탁|송금|입금|계좌|번호|으로|로|님|정도|정확|확인|보내|보낼|보냈|드릴|드려|문의|연락|전화|하나|우리|국민|신한|기업|농협|카카오|토스|케이|앞|명의|본인|사장|대표|고객|지금|오늘|내일|어제|이거|이것|그거|저거|나중|정말|모임|통장|주택|청약|마감|고마|감사|안녕|소포|택배|엄마|아빠|언니|오빠|누나|동생|여기|거기|저기|이번|다음|지난|잔액|원금|자동|대출|적금|카톡|알림|완료|결제|환불|주문)/;
const HOLDER_STOP_WORD = /^(?:정기|정기예금|정기적금|이자|최근|신규|문자|공유|조회|전송|성공|실패|금액|출금)$/;
// 빈칸으로 띄우거나 붙여 쓴 계좌번호에 쓰는 은행 말(엄격). 이 꼴은 날짜·시각·전화·승인번호와 구별이 안 되어 은행이 분명할 때만 본다.
// '은행·뱅크·금고'가 붙은 이름과 '계좌'·'입금'은 앞뒤 가까이에 있으면 되고, 짧은 은행 이름('국민', '우리', '하나' …)은 흔한 말이기도 해서
// 번호에 바로 붙어 있고 뒤에 다른 글자가 이어지지 않을 때만 본다('신한 110…', '… 카카오'는 은행, '우리 집 02 …', '국민연금 …', '… 하나요'는 아님).
const BANK_STRONG = /은행|뱅크|카뱅|농협|신협|수협|새마을금고|우체국|계좌|입금|예금주|송금|kakao ?bank|toss ?bank/i;
const BANK_SHORT = '(?:(?:KB|NH|IBK|SC|kb|nh|ibk)\\s?)?(?:국민|신한|우리|하나|기업|농협|카카오|토스|케이|씨티|제일|부산|대구|경남|광주|전북|제주|수협|신협|새마을)';
const SHORT_BEFORE = new RegExp(`(?:^|[^가-힣])${BANK_SHORT}[\\s:：]*$`);
const SHORT_AFTER = new RegExp(`^\\s*${BANK_SHORT}(?![가-힣])`);
function bankStrict(text, start, end, ctx = null) {
  const pre = ((ctx?.before ? ctx.before + '\n' : '') + text.slice(0, start)).slice(-30);
  const post = (text.slice(end) + (ctx?.after ? '\n' + ctx.after : '')).slice(0, 30);
  return BANK_STRONG.test(pre.slice(-14).replace(/\s/g, '')) || BANK_STRONG.test(post.slice(0, 12).replace(/\s/g, '')) || SHORT_BEFORE.test(pre) || SHORT_AFTER.test(post);
}
// 예금주 이름 규칙의 조각: 은행 이름(글자 인식이 띄어 읽어도 됨), 계좌번호, 이름(붙여 쓴 2~4글자 또는 한 글자씩 띄어 읽은 것, 뒤에 다른 낱말이 이어지지 않음)
const H_BANK = '(?:은\\s?행|뱅\\s?크|카\\s?뱅|농\\s?협|신\\s?협|수\\s?협|우\\s?체\\s?국|금\\s?고|국\\s?민|신\\s?한|우\\s?리|하\\s?나|기\\s?업|카\\s?카\\s?오|토\\s?스|씨\\s?티|제\\s?일)';
const H_NUM = '((?:\\d{2,9}(?:[ -]\\d{1,9}){1,4}|\\d{10,14}))(?![\\d-])';
const H_NAME = '[(（]?\\s?([가-힣]{2,4}?|[가-힣](?: [가-힣]){1,3})(?=\\s*(?:$|[^가-힣\\s]|입니다|이에요|예요|이요|님|씨))';
function holderCheck(m) {
  const n = digitsOf(m[1]).length;
  const v = m[2].replace(/\s/g, '');
  if (n < 10 || n > 14 || !SURNAME.includes(v[0]) || HOLDER_STOP.test(v) || HOLDER_STOP_WORD.test(v) || notName(v)) return 0;
  return 0.8;
}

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
    check: (m, text, ctx) => {
      const n = digitsOf(m[0]).length;
      if (n < 10 || n > 14) return 0;
      const before = text.slice(Math.max(0, m.index - 14), m.index);
      if (INVOICE_KW.test(before)) return 0; // 송장 규칙이 맡음
      const k = nearBank(text, m.index, m.index + m[0].length, ctx);
      return k.before || k.after ? 0.95 : 0.6;
    },
  },
  {
    // 빈칸으로 띄우거나 붙여 쓴 계좌번호('3333 00 1234567', '1002000123456', '3333-051234567'). 이 꼴은 다른 숫자와 구별이 안 되어
    // 은행이 분명할 때만 본다(bankStrict). 사용자 화면 캡처(채팅 앱, 2026-12-07)의 '3333 05 …카카오뱅크 …'(은행 이름이 번호 뒤에 붙음)를 못 찾아서 더함.
    // 숫자 묶음이 길게 이어지면('… 1234567 50000원') 같은 자리에서 묶음을 하나씩 줄여 10~14자리를 찾고, 없으면 다음 묶음부터 다시 본다('1:46 3333 …').
    // 날짜('2026 12 07 14')와 지역 전화번호('02 1234 5678')는 뺀다.
    type: 'account', label: '계좌번호 꼴', retry: true,
    re: /(?<![\d-])\d{2,14}(?:[ -]\d{1,9}){0,4}(?![\d-])/g,
    pick: (m, text, ctx) => {
      const g = [...m[0].matchAll(/\d+/g)];
      for (let k = g.length; k >= 1; k--) {
        const sub = m[0].slice(0, g[k - 1].index + g[k - 1][0].length);
        const n = digitsOf(sub).length;
        if (n < 10 || n > 14) continue;
        if (k > 1 && (g[0][0].length > 9 || g.slice(0, k - 1).some((x) => x[0].length < 2) || (k < 3 && g[k - 1][0].length < 2))) continue;
        if (/^(?:19|20)\d{2}[ -](?:0?[1-9]|1[0-2])(?:[ -]|$)/.test(sub)) return null;
        if (/^0(?:2|[3-6]\d|70)[ -]\d{3,4}[ -]\d{4}$/.test(sub)) return null;
        if (bankStrict(text, m.index, m.index + sub.length, ctx)) return { start: m.index, end: m.index + sub.length, conf: 0.9 };
      }
      return null;
    },
  },
  {
    type: 'invoice', label: '송장번호 꼴',
    re: /(?<!\d)(\d{4})[ -]?(\d{4})[ -]?(\d{4,5})(?!\d)/g,
    check: (m, text, ctx) => {
      const before = text.slice(Math.max(0, m.index - 14), m.index);
      const k = nearBank(text, m.index, m.index + m[0].length, ctx);
      if (!INVOICE_KW.test(before) && (k.before || k.after)) return 0.5; // 계좌 규칙(0.9 이상)이 잡으면 그쪽이 이김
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
    // 글자 인식이 한 글자씩 띄어 읽은 '…구 …로/길 12'('예 시 시 가 상 구 샘 플 로 12'). 명령줄 Tesseract가 예시 4번 송장에서 이렇게 읽어
    // 주소를 놓쳤다(브라우저는 붙여 읽어 찾음, 2026-12-07). 띄어 읽은 문장('지 구 를 돌 아 오 는 길 3', '친 구 집 으 로 3시', '연 구 소 앞 길 5')은
    // 길 이름이 조사로 시작하거나 '으'·'앞'·'뒤'로 끝나면 뺀다. 가린 칸 읽기에는 쓰지 않는다(잡글자가 한 글자씩 띄어 읽히기 쉬움).
    type: 'address', label: '주소 꼴', exposedOnly: true,
    // 첫 글자도 홀로 선 글자여야 한다(앞 낱말 '주소'의 '소'부터 잡아 이름표까지 주소 칸에 넣지 않게, 2026-12-08)
    re: /(?<![가-힣])(?:[가-힣] ){1,7}(?:구|군) ((?:[가-힣] ){1,9})(?:로|길) ?\d{1,4}(?:-\d{1,4})?(?!\d)/g,
    check: (m) => (/^[을를은는이가에와과도의랑]/.test(m[1]) || /(?:으|앞|뒤|옆|안|밖) $/.test(m[1]) ? 0 : 0.8),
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
    // 계좌번호 바로 뒤 '은행 이름 + 예금주'('3333 00 1234567카카오뱅크 홍길동', '110123456789 신한 홍길동', '… KB국민은행 (홍길동)').
    // 이름표가 없으므로 흔한 성씨로 시작하고, 이체 안내 말이나 흔한 낱말이 아니고, 뒤에 다른 낱말이 이어지지 않을 때만 본다.
    // 앞 줄을 이어 붙여 찾는다(글자 인식이 '…1234567' / '예시뱅크 홍길동'처럼 줄을 나눠 읽어도). 자리 수가 넘치면('1:46 3333 …') 다음 묶음부터 다시 본다.
    type: 'name', label: '예금주 이름 꼴', value: 2, retry: true, joinBefore: true,
    re: new RegExp(`(?<![\\d-])${H_NUM}\\s?(?:[A-Za-z]{1,3}\\s?)?(?:[가-힣]\\s?){0,4}${H_BANK}\\s?${H_NAME}`, 'dg'),
    check: holderCheck,
  },
  {
    // 은행 이름 → 계좌번호 → 예금주('카카오뱅크 3333 05 1234567 홍길동', '국민 123456-01-123456 김예시')
    type: 'name', label: '예금주 이름 꼴', value: 2, retry: true, joinBefore: true,
    re: new RegExp(`${H_BANK}\\s?[:：]?\\s?${H_NUM}\\s?${H_NAME}`, 'dg'),
    check: holderCheck,
  },
  {
    // 이름표 '생년월일'·'생일' 바로 뒤의 날짜. 연도(19xx·20xx) + 년/구분자 + 월 숫자까지 있으면 나머지(월 글자·날)는 글자 인식이 깨뜨려도 본다:
    // 사용자 실제 성적증명서 사진(2026-12-08)에서 글자 인식이 '…년 # 월 ## 일'의 '월'을 '?'로, 날을 잡글자로 읽어 생년월일을 놓쳤다.
    // 덮을 칸이 날까지 닿도록 16자 안의 '일'까지 값에 넣는다(없으면 월 숫자까지). 그 사진에서는 월 숫자와 '일' 사이가 14자로 읽혔다.
    // 이름표의 '월'도 글자 인식이 '뭘'·'윌'처럼 읽는다(같은 사진을 브라우저 글자 인식은 '생 년 뭘 일'로 읽음).
    type: 'birth', label: '생년월일 꼴', value: 2,
    re: /(?<![가-힣])(생\s?년\s?[월뭘윌웰왈]\s?일|생\s?일)(?:\s*[:：;]\s*|\s+)((?:19|20)\d{2}\s?(?:년|[.\-/])\s?\d{1,2}(?:(?:\s?(?:월|[.\-/])\s?\d{1,2}(?:\s?일)?)|[^\n,]{0,16}?일(?![가-힣]))?(?!\d)|\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{6}(?!\d))/dg,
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
export function findPatterns(rawText, { labeled = true, context = null } = {}) {
  const text = normalizeOcrText(rawText);
  const ctx = context ? { before: normalizeOcrText(context.before || ''), after: normalizeOcrText(context.after || '') } : null;
  const hits = [];
  for (const rule of RULES) {
    if (!labeled && (LABELED.has(rule.type) || rule.exposedOnly)) continue;
    // joinBefore: 앞 줄을 이어 붙여 찾고, 이 줄 안에 든 값만 남긴다
    const pre = rule.joinBefore && ctx?.before ? ctx.before + '\n' : '';
    const T = pre + text;
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(T))) {
      let conf, st, en;
      if (rule.pick) {
        const p = rule.pick(m, T, ctx);
        conf = p ? p.conf : 0;
        [st, en] = p ? [p.start, p.end] : [m.index, m.index + m[0].length];
      } else {
        conf = rule.check(m, T, ctx);
        [st, en] = rule.value ? m.indices[rule.value] : [m.index, m.index + m[0].length];
      }
      const val = T.slice(st, en);
      if (conf > 0) {
        if (st >= pre.length) hits.push({ type: rule.type, label: rule.labelOf ? rule.labelOf(m) : rule.label, start: st - pre.length, end: en - pre.length, value: val.trim(), digits: digitsOf(val).length, confidence: conf });
      }
      // 자리 수가 넘쳐 버렸으면 다음 묶음부터 다시 찾는다('1:46 3333 05 …')
      else if (rule.retry) rule.re.lastIndex = m.index + 1;
      // 이름표가 붙은 값을 버렸으면 값 자리부터 다시 찾는다('신청인 성명: 홍길동'에서 '성명'을 버린 뒤 '성명: 홍길동'을 찾게)
      else if (rule.value) rule.re.lastIndex = st;
      if (m[0].length === 0) rule.re.lastIndex++;
    }
  }
  hits.sort((a, b) => b.confidence - a.confidence || (b.end - b.start) - (a.end - a.start));
  const out = [];
  for (const h of hits) if (!out.some((o) => h.start < o.end && o.start < h.end)) out.push(h);
  out.sort((a, b) => a.start - b.start);
  return joinAddress(out, text);
}

// 한 주소를 두 조각으로 세지 않는다: 도로명 주소 바로 뒤 '101동 1001호'처럼 주소 꼴끼리 빈칸·쉼표만 사이에 두고 붙어 있으면 하나로 합친다.
// 배포 주소 브라우저 확인(#57, 2026-12-08)에서 예시 4번 '주소 예 시 시 가 상 구 샘 플 로 12, 101 동 1001 호'를 주소 2개로 세어
// '안 가린 개인정보가 3개 보여요'라고 했다(그림에는 주소 1개 + 전화번호 1개).
function joinAddress(hits, text) {
  const out = [];
  for (const h of hits) {
    const p = out[out.length - 1];
    if (p && p.type === 'address' && h.type === 'address' && h.start >= p.end && /^[\s,.()]{0,3}$/.test(text.slice(p.end, h.start))) {
      p.end = h.end;
      p.value = text.slice(p.start, p.end).trim();
      p.digits = digitsOf(p.value).length;
      p.confidence = Math.max(p.confidence, h.confidence);
    } else out.push({ ...h });
  }
  return out;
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
    case 'address': return (/^(?:[가-힣] )+/.test(v) ? v.replace(/([가-힣]) (?=[가-힣])/g, '$1') : v).replace(/\d/g, '*').replace(/([가-힣]{2,})(로|길)/, (s, a, b) => a[0] + '*'.repeat(a.length - 1) + b);
    case 'plate': return v.replace(/\d(?=\d{2})/g, '*');
    case 'name': return v.replace(/\s/g, '').replace(/^(.)(.*)$/, (s, a, b) => a + '*'.repeat(b.length));
    // 글자 인식이 깨뜨린 잡글자('? 수 근 경 \')는 화면에 옮기지 않는다
    case 'birth': return v.replace(/[^\d년월일.\-/\s]/g, '').replace(/\d/g, '*').replace(/\s+/g, ' ').trim();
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
