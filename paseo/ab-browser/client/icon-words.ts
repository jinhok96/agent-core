import type { PageIcon } from "../shared/contracts";

/** 우리말로 찾는 lucide 이름의 조각. 「앞에 시계 아이콘」 처럼 말하던 대로 찾게 한다. */
const WORDS: Record<string, string> = {
  시계: "clock alarm timer watch history", 시간: "clock timer hourglass history", 달력: "calendar", 날짜: "calendar", 일정: "calendar", 마감: "calendar-clock clock-alert alarm hourglass", 기록: "history scroll notebook",
  검색: "search", 찾기: "search", 필터: "funnel filter list-filter sliders", 정렬: "arrow-up-down arrow-down-up arrow-down-wide", 설정: "settings cog sliders wrench", 조절: "sliders",
  사람: "user circle-user person", 사용자: "user", 회원: "user users id-card", 팀: "users", 모임: "users", 담당: "user-check user", 프로필: "circle-user user",
  폴더: "folder", 파일: "file", 문서: "file-text file book notebook", 노트: "notebook sticky-note", 메모: "sticky-note notebook", 책: "book library", 강의: "graduation-cap presentation book-open circle-play", 학습: "graduation-cap book-open", 수업: "presentation graduation-cap",
  링크: "link", 외부: "external-link square-arrow-out-up-right", 열기: "external-link folder-open panel", 이동: "arrow-right move", 공유: "share forward", 복사: "copy clipboard", 붙여넣기: "clipboard-paste", 첨부: "paperclip",
  별: "star", 즐겨찾기: "star bookmark", 하트: "heart", 좋아요: "thumbs-up heart", 싫어요: "thumbs-down", 북마크: "bookmark", 태그: "tag", 라벨: "tag", 깃발: "flag", 핀: "pin", 고정: "pin", 우선순위: "signal flag chevrons-up arrow-up",
  알림: "bell", 종: "bell", 메일: "mail inbox", 편지: "mail", 전화: "phone", 채팅: "message", 대화: "message messages", 댓글: "message-square message-circle", 말풍선: "message", 답글: "reply corner-down-right", 전송: "send", 보내기: "send",
  체크: "check", 완료: "circle-check check badge-check", 확인: "check circle-check", 미완료: "circle circle-dashed", 할일: "list-todo square-check", 목록: "list", 닫기: "x", 취소: "x ban undo", 삭제: "trash x", 휴지통: "trash", 되돌리기: "undo rotate-ccw", 복원: "rotate-ccw archive-restore undo", 보관: "archive",
  추가: "plus circle-plus", 더하기: "plus", 새: "plus file-plus", 빼기: "minus", 수정: "pencil square-pen pen", 편집: "pencil square-pen pen", 연필: "pencil", 저장: "save bookmark", 더보기: "ellipsis chevron-down", 점: "ellipsis dot circle-dot", 메뉴: "menu ellipsis",
  화살표: "arrow chevron move", 위: "arrow-up chevron-up", 아래: "arrow-down chevron-down", 왼쪽: "arrow-left chevron-left", 오른쪽: "arrow-right chevron-right", 펼치기: "chevron-down chevrons-up-down unfold expand maximize", 접기: "chevron-up fold minimize panel", 꺾쇠: "chevron corner", 꺽쇠: "chevron corner",
  다운로드: "download", 내려받기: "download", 업로드: "upload", 올리기: "upload", 새로고침: "refresh rotate-cw", 반복: "repeat refresh", 로딩: "loader", 진행: "loader circle-dashed activity", 동기화: "refresh",
  이미지: "image", 사진: "image camera", 영상: "video clapperboard film", 비디오: "video", 재생: "play circle-play", 정지: "square circle-stop pause", 일시정지: "pause", 소리: "volume", 음소거: "volume-x volume-off mic-off", 마이크: "mic", 카메라: "camera", 방송: "radio cast tv podcast", 라이브: "radio",
  잠금: "lock", 자물쇠: "lock", 열쇠: "key", 비밀번호: "key lock rectangle-ellipsis", 눈: "eye", 보기: "eye", 숨기기: "eye-off", 방패: "shield", 보안: "shield lock", 금지: "ban circle-slash",
  경고: "triangle-alert circle-alert octagon-alert", 주의: "triangle-alert circle-alert", 오류: "circle-x circle-alert bug", 정보: "info", 도움말: "circle-question life-buoy", 물음표: "circle-question", 버그: "bug", 느낌표: "circle-alert",
  집: "house", 홈: "house", 회사: "building briefcase", 학교: "school", 가방: "briefcase shopping-bag backpack", 가게: "store", 지도: "map", 위치: "map-pin locate navigation", 세계: "globe earth", 언어: "languages globe", 번역: "languages",
  돈: "banknote coins wallet circle-dollar", 결제: "credit-card receipt wallet", 카드: "credit-card id-card", 영수증: "receipt", 쿠폰: "ticket", 할인: "percent badge-percent tag", 장바구니: "shopping-cart shopping-bag shopping-basket", 선물: "gift", 포인트: "coins gem", 배송: "truck package", 상자: "box package archive", 상품: "package box shopping-bag",
  상: "award trophy medal", 트로피: "trophy", 메달: "medal award", 왕관: "crown", 순위: "trophy list-ordered chart", 목표: "target goal crosshair", 스프린트: "iteration rotate rocket zap timer", 로켓: "rocket", 번개: "zap", 불: "flame", 인기: "flame trending-up", 반짝: "sparkle", 추천: "sparkle thumbs-up star", 새기능: "sparkle", 폭죽: "party-popper", 축하: "party-popper",
  그래프: "chart trending", 차트: "chart", 통계: "chart", 상승: "trending-up", 하락: "trending-down", 표: "table sheet grid", 격자: "grid", 보드: "kanban columns layout", 레이아웃: "layout panel", 사이드바: "panel", 층: "layers", 구조: "network workflow list-tree folder-tree", 트리: "list-tree folder-tree tree", 상위: "corner-left-up arrow-up", 하위: "corner-down-right list-tree", 관계: "link network git-compare waypoints",
  해: "sun", 라이트: "sun", 달: "moon", 다크: "moon", 구름: "cloud", 색: "palette", 붓: "brush paintbrush", 글자: "type text letter", 굵게: "bold", 제목: "heading", 인용: "quote", 코드: "code braces terminal", 터미널: "terminal", 가지: "git-branch", 머지: "git-merge", 데이터: "database", 서버: "server", 로봇: "bot", 인공지능: "bot brain sparkle", 전구: "lightbulb", 아이디어: "lightbulb",
  로그인: "log-in", 로그아웃: "log-out", 나가기: "log-out door", 인쇄: "printer", 전체화면: "maximize fullscreen expand", 확대: "zoom-in maximize", 축소: "zoom-out minimize shrink", 손: "hand pointer", 끌기: "grip move", 드래그: "grip move", 마우스: "mouse", 키보드: "keyboard", 휴대폰: "smartphone phone", 모바일: "smartphone", 컴퓨터: "monitor laptop", 원: "circle", 네모: "square",
};

/** 화면에 흔히 쓰는 아이콘. 레포가 쓰는 것이 없을 때 앞에 보인다. */
const COMMON = "plus,x,check,search,pencil,trash-2,clock,calendar,bell,settings,user,users,folder,file-text,link,copy,share-2,download,upload,star,heart,eye,eye-off,lock,info,circle-help,triangle-alert,circle-check,chevron-down,chevron-right,arrow-right,arrow-left,ellipsis,menu,filter,list-filter,refresh-cw,external-link,message-square,mail,image,play,flag,tag,bookmark,house".split(",");

/** 찾는 말에 맞는 아이콘. 비우면 레포에서 많이 쓰는 것, 흔히 쓰는 것, 이름 순. */
export function findIcons(icons: readonly PageIcon[], said: string): PageIcon[] {
  const word = said.trim().toLowerCase().replace(/\s*아이콘$/, "").replace(/\s+/g, "-");
  // 레포가 쓰는 것이 앞에 온다. 그다음은 화면에 흔히 쓰는 것이고, 나머지는 이름 순이다.
  if (!word) {
    const at = (name: string) => COMMON.indexOf(name) + 1 || COMMON.length + 1;
    return icons.map((icon, i) => ({ icon, i })).sort((a, b) => (b.icon.used ?? 0) - (a.icon.used ?? 0) || at(a.icon.name) - at(b.icon.name) || a.i - b.i).map((one) => one.icon);
  }
  const korean = /[가-힣]/.test(word);
  const keys = korean ? Object.keys(WORDS).filter((k) => k === word || (word.length > 1 && k.length > 1 && (k.includes(word) || word.includes(k)))).sort((a, b) => Number(b === word) - Number(a === word)).flatMap((k) => WORDS[k].split(" ")) : [word];
  /** 레포에서 쓰는 것, 이름이 똑같은 것, 그 말로 시작하는 것, 가운데에 든 것 순. */
  const rank = ({ name, used }: PageIcon) => {
    const at = keys.findIndex((k) => name === k || name.startsWith(`${k}-`));
    if (at >= 0) return (used ? 0 : name === keys[at] ? 1 : 2) * 100 + at;
    return keys.some((k) => `-${name}-`.includes(`-${k}-`) || (!korean && name.includes(k))) ? 300 : -1;
  };
  return icons.map((icon) => ({ icon, at: rank(icon) })).filter((one) => one.at >= 0).sort((a, b) => a.at - b.at || (b.icon.used ?? 0) - (a.icon.used ?? 0)).map((one) => one.icon);
}
