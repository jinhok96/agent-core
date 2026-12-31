/** 구글 캘린더 「대한민국의 휴일」 공개 달력. 키 없이 받고, 대체공휴일·선거일을 포함한다. */
const URL = "https://calendar.google.com/calendar/ical/ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics";
/** 받은 목록을 다시 받을 간격. 공휴일은 거의 바뀌지 않는다. */
const REFRESH_MS = 24 * 3_600_000;
/** 받기에 실패하면 이만큼 뒤에 다시 받는다. */
const RETRY_MS = 3_600_000;

let holidays = new Set<string>();
let nextFetchAt = 0;

/** 로컬 날짜 키(YYYYMMDD). */
export function dateKey(date: Date) {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
}

/** ICS 에서 공휴일(설명이 「공휴일」인 일정) 날짜를 뽑는다. 어버이날 같은 「기념일」은 뺀다. */
export function parseHolidays(ics: string) {
  const days = new Set<string>();
  for (const [, event] of ics.replace(/\r?\n[ \t]/g, "").matchAll(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/g)) {
    const day = /DTSTART;VALUE=DATE:(\d{8})/.exec(event)?.[1];
    if (day && /^DESCRIPTION:공휴일/m.test(event)) days.add(day);
  }
  return days;
}

/** 공휴일 날짜 키 목록. 하루마다 다시 받고, 받기에 실패하면 지난 목록(처음이면 빈 목록)을 쓴다. */
export async function koreanHolidays() {
  if (Date.now() < nextFetchAt) return holidays;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = parseHolidays(await res.text());
    if (parsed.size === 0) throw new Error("공휴일을 찾지 못함");
    holidays = parsed;
    nextFetchAt = Date.now() + REFRESH_MS;
  } catch (err) {
    console.error("[dispatch-board] 공휴일 달력 받기 실패", err instanceof Error ? err.message : err);
    nextFetchAt = Date.now() + RETRY_MS;
  } finally {
    clearTimeout(timer);
  }
  return holidays;
}
