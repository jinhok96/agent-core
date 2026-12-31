/** 이 기기 시간대의 날짜(YYYY-MM-DD). 로그 파일 이름과 같은 기준이다. */
export function localDay(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
