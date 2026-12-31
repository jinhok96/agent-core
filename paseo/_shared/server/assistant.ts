/** 봇(`bot` 플러그인)의 머리 세션에 붙는 라벨. 숨은(background) 세션이지만 사용자를 대신해 화면을 다루므로 화면 도구를 준다. */
export const ASSISTANT_LABEL = "agent-core.assistant";

/** 화면 도구를 붙일 세션인지. 루틴·숨은 세션은 자기 절차가 있어 빼고, 봇의 머리만 예외로 받는다. */
export const wantsTools = (request: { background?: boolean; purpose: string; labels: Readonly<Record<string, string>> }) =>
  request.purpose === "interactive" && (!request.background || request.labels[ASSISTANT_LABEL] === "1");

/** 다른 세션에 시키는 글에 이런 말이 있으면, 봇이 직접 하지 않아도 되돌리기 어려운 일로 이어진다. */
export const RISKY =
  /머지|병합|merge|삭제|지워|지우|제거|폐기|초기화|delete|remove|\brm\b|\bdrop\b|truncate|배포|deploy|릴리스|release|publish|푸시|\bpush\b|올려|올리|force|reset --hard|결제|프로덕션|production|운영 ?(서버|db|디비)/i;

/**
 * 봇이 카드로 세션을 열 때, 카드에 적힌 지시가 위험하면 돌려줄 말. 봇이 그 글을 risk 에 그대로 넣어 다시 부르면
 * 봇의 권한 훅이 사용자에게 그 글을 보이고 허락을 받는다. 사용자가 직접 보는 세션이 부른 것이면 null 이다.
 */
export function riskOf(agent: { background: boolean }, text: string, risk: string | undefined): string | null {
  if (!agent.background || !RISKY.test(text) || risk?.trim() === text.trim()) return null;
  return `이 카드의 지시에는 되돌리기 어려운 일이 들어 있어 사용자의 허락이 필요합니다. 아래 글을 risk 에 한 글자도 바꾸지 않고 넣어 다시 부르세요. 부르면 화면이 허락을 받습니다.\n\n${text}`;
}
