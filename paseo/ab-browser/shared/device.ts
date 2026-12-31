/*
 * 모바일·태블릿 프리셋의 기기 흉내(UA 와 터치 기기 표시). 디자인 시스템 폭 프리셋은 폭만 본다.
 * 마우스를 터치로 바꿔 보내는 Emulation.setEmitTouchEventsForMouse 는 쓰지 않는다. agent-browser 의 click·hover 가 답을 못 받고 멈춘다.
 */
const DEVICES = {
  phone: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", platform: "iPhone" },
  tablet: { userAgent: "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", platform: "iPad" },
};

export type Device = "phone" | "tablet" | "none";

export const deviceOf = (preset: string): Device =>
  preset === "390x844" || preset === "844x390" ? "phone" : preset === "768x1024" || preset === "1024x768" ? "tablet" : "none";

export const deviceCommands = (device: Device): Array<[method: string, params: Record<string, unknown>]> => [
  ["Emulation.setUserAgentOverride", device === "none" ? { userAgent: "" } : DEVICES[device]],
  ["Emulation.setTouchEmulationEnabled", device === "none" ? { enabled: false } : { enabled: true, maxTouchPoints: 5 }],
];
