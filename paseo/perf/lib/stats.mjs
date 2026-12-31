/** 순서 통계(선형 보간). */
export function quantile(values, q) {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return null;
  const at = (v.length - 1) * q;
  const low = Math.floor(at);
  return v[low] + ((v[low + 1] ?? v[low]) - v[low]) * (at - low);
}

export const round = (n, digits = 1) => (n === null || n === undefined ? null : +n.toFixed(digits));

/** 표본 → 결과 칸 { value(p95), p50, max, n, detail }. */
export const p95 = (values, detail) => ({ value: round(quantile(values, 0.95), 2), p50: round(quantile(values, 0.5), 2), max: round(Math.max(...values), 2), n: values.length, ...(detail ? { detail } : {}) });
