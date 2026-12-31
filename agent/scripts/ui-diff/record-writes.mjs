// Next 서버 프로세스에 `NODE_OPTIONS=--import <이 파일>` 로 싣는다. 앱 코드는 고치지 않는다.
// ui-diff 는 화면을 찍을 때마다 브라우저에 `uidiff=<촬영 id>` 쿠키를 넣는다. 그 쿠키가 실린 요청을 처리하는 동안
// (AsyncLocalStorage 로 이어지는 비동기 흐름 전체) 일어난 일을 촬영 id 로 묶어 UIDIFF_RECORD 파일에 한 줄씩 남긴다.
// 그래서 여러 화면을 동시에 찍어도 기록이 섞이지 않는다.
//   - 백엔드 쓰기(POST·PUT·PATCH·DELETE): 기본은 보내지 않고 스텁 응답. forward 면 실제로 보낸다(dev 데이터가 바뀐다).
//   - 백엔드 조회(GET): record 파일에 응답을 남긴다. replay 파일에 같은 요청이 있으면 백엔드 대신 그 응답을 돌려준다
//     — 전·후·재촬영이 같은 데이터를 보게 해서 dev 데이터 변경·백엔드 난수가 차이로 나오지 않게 한다.
//   - 서버 console.error·warn(SSR 경고·응답 스키마 오류처럼 브라우저 콘솔에 안 오는 것).
//   - 그 요청 안에서는 Date 를 화면 시계 시작 시각(t0)부터, Math.random 을 요청 주소로 정한 씨앗부터 돌린다
//     — 서버 렌더링 결과가 페이지 시계와 같은 시각·같은 난수로 나온다(하이드레이션 불일치·무작위 문구 방지).
// 촬영별 설정은 ui-diff 가 `<UIDIFF_RECORD>.ctl.json` 에 적는다:
//   { "default": { "mode": "stub", "pass": ["정규식"] }, "captures": { "<id>": { "mode", "stubs", "record", "replay", "t0" } } }
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';

const file = process.env.UIDIFF_RECORD;
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
// 앱 백엔드가 아닌 곳(Next 텔레메트리·npm 보안 점검 등)은 손대지 않고 그대로 보낸다.
const HOSTS = new RegExp(process.env.UIDIFF_HOSTS ?? '.');
const SKIP = /(^|\.)(nextjs\.org|npmjs\.org|vercel\.com|sentry\.io)$/;
const isApp = (host) => !LOCAL.has(host) && HOSTS.test(host) && !SKIP.test(host);

const RealDate = Date;
const realRandom = Math.random;
const als = new AsyncLocalStorage();

const control = () => {
  try {
    return JSON.parse(readFileSync(`${file}.ctl.json`, 'utf8'));
  } catch {
    return {};
  }
};
const settings = (id) => {
  const c = control();
  return { ...(c.default ?? {}), ...((id && c.captures?.[id]) ?? {}), pass: c.default?.pass ?? [] };
};
const write = (rec) => appendFileSync(file, `${JSON.stringify({ t: RealDate.now(), id: als.getStore()?.id ?? null, ...rec })}\n`);

// 본문을 비교하기 좋은 줄 목록으로 바꾼다. JSON 은 `경로 = 값` 으로 펴고 경로 순으로 정렬한다.
const flatten = (value, path, out) => {
  if (value !== null && typeof value === 'object') {
    const entries = Array.isArray(value) ? value.map((v, i) => [`[${i}]`, v]) : Object.keys(value).sort().map((k) => [`.${k}`, value[k]]);
    if (!entries.length) out.push(`${path || '.'} = ${Array.isArray(value) ? '[]' : '{}'}`);
    for (const [k, v] of entries) flatten(v, `${path}${k}`, out);
  } else out.push(`${path || '.'} = ${JSON.stringify(value)}`);
  return out;
};

const describe = async (body) => {
  if (body == null) return [];
  if (typeof body === 'string') {
    try {
      return flatten(JSON.parse(body), '', []);
    } catch {
      return [`text = ${JSON.stringify(body.slice(0, 2000))}`];
    }
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const lines = [];
    for (const [k, v] of body.entries()) lines.push(typeof v === 'string' ? `form.${k} = ${JSON.stringify(v)}` : `form.${k} = <file ${v.name} ${v.type} ${v.size}B>`);
    return lines.sort();
  }
  if (body instanceof URLSearchParams) return [...body.entries()].map(([k, v]) => `param.${k} = ${JSON.stringify(v)}`).sort();
  return [`body = <${Object.prototype.toString.call(body)}>`];
};

const clean = (s) =>
  s
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\d+(\.\d+)?\s?(ms|s)\b/g, '‹t›')
    .split('\n')[0]
    .slice(0, 300);
const hookConsole = () => {
  for (const level of ['error', 'warn']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      try {
        const text = clean(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : (JSON.stringify(a) ?? String(a)))).join(' '));
        if (text.trim()) write({ kind: 'log', level, text });
      } catch {}
      orig(...args);
    };
  }
};

// 요청 안의 시각·난수. 요청 밖(빌드·타이머 등)은 실제 값을 쓴다.
const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
// 요청 안에서는 화면 시계 시작 시각(t0)에 멈춘다 — 렌더링이 0.1초든 2초든 같은 시각을 그려야 페이지 시계와 맞는다
// (초 단위 카운트다운의 하이드레이션 불일치). 5초 넘게 걸리는 요청만 그 뒤로 시간이 가게 해 마감 시각을 기다리는 반복이 끝나게 한다.
const clockNow = () => {
  const s = als.getStore();
  return s ? s.t0 + Math.max(0, RealDate.now() - s.start - 5000) : RealDate.now();
};
function UDate(...a) {
  if (!new.target) return new RealDate(clockNow()).toString();
  return Reflect.construct(RealDate, a.length ? a : [clockNow()], new.target);
}
// 정적 메서드(parse·UTC 등)는 자기 속성으로 복사한다 — Next 는 Date 의 자기 속성만 복사해 감싼다(상속분은 사라진다).
for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(RealDate))) if (!['length', 'name', 'prototype'].includes(k)) Object.defineProperty(UDate, k, d);
UDate.prototype = RealDate.prototype;
UDate.now = clockNow;

const idOf = (req) => {
  const m = /(?:^|;\s*)uidiff=([^;]+)/.exec(req.headers?.cookie ?? '');
  return m ? decodeURIComponent(m[1]) : null;
};

// 재생: 같은 요청이 여러 번이면 기록된 순서대로 돌려주고, 다 쓰면 마지막 것을 되풀이한다.
const replays = new Map();
const loadReplay = (path) => {
  let stamp;
  try {
    const st = statSync(path);
    stamp = `${path}:${st.mtimeMs}:${st.size}`;
  } catch {
    return new Map();
  }
  if (!replays.has(stamp)) {
    const m = new Map();
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (!m.has(r.key)) m.set(r.key, []);
        m.get(r.key).push(r);
      } catch {}
    }
    replays.set(stamp, m);
  }
  return replays.get(stamp);
};
const used = new Map();
const nextIndex = (id, key) => {
  const k = `${id}\n${key}`;
  const n = used.get(k) ?? 0;
  used.set(k, n + 1);
  return n;
};
const DROP_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie']);
const keepHeaders = (headers) => Object.fromEntries([...headers].filter(([k]) => !DROP_HEADERS.has(k.toLowerCase())));
const NULL_BODY = new Set([101, 204, 205, 304]);

if (file) {
  hookConsole();
  globalThis.Date = UDate;
  Math.random = () => als.getStore()?.random() ?? realRandom();

  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, ...rest) {
    const id = event === 'request' ? idOf(req) : null;
    if (!id) return emit.call(this, event, req, ...rest);
    const { t0 } = settings(id);
    const seedUrl = String(req.url ?? '').replace(/([?&])_rsc=[^&]*&?/, '$1');
    return als.run({ id, t0: t0 ?? RealDate.now(), start: RealDate.now(), random: seeded(hash(`${req.method} ${seedUrl}`)) }, () => emit.call(this, event, req, ...rest));
  };

  // 앱이 부르는 fetch 바로 위에서 가로챈다. Next 는 시작할 때 globalThis.fetch 를 자기 캐시(revalidate) 래퍼로 바꾸는데,
  // 그 아래에서 가로채면 캐시 적중은 기록·재생을 거치지 않는다. 그래서 globalThis.fetch 를 접근자로 두고, 누가 바꿔 넣든
  // 지금 값을 Proxy 로 감싸 돌려준다(Proxy 라 __nextPatched 같은 표시는 그대로 보인다). 래퍼 안에서 다시 부르는 fetch 는 통과시킨다.
  let current = globalThis.fetch;
  const inner = new AsyncLocalStorage();
  const proxies = new WeakMap();
  const wrap = (f) => {
    if (typeof f !== 'function') return f;
    if (!proxies.has(f)) proxies.set(f, new Proxy(f, { apply: (target, self, args) => (inner.getStore() ? Reflect.apply(target, self, args) : inner.run(true, () => intercept(target, self, args[0], args[1] ?? {}))) }));
    return proxies.get(f);
  };
  Object.defineProperty(globalThis, 'fetch', { configurable: true, enumerable: true, get: () => wrap(current), set: (v) => void (current = v) });
  const intercept = async (original, self, input, init) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input));
    // 연결 자체가 실패하면(fetch failed·시간 초과) 남긴다 — ui-diff 가 그 촬영을 다시 찍는다.
    // 본문을 받다 끊긴 것(원본 시간 초과 등)도 같다.
    const fail = (e) => {
      if (als.getStore()) write({ kind: 'neterr', method: (init.method ?? req?.method ?? 'GET').toUpperCase(), host: url.host, path: url.pathname, message: `${e?.name ?? 'Error'}: ${e?.cause?.code ?? e?.message ?? e}`.slice(0, 120) });
      throw e;
    };
    const pass = () => Promise.resolve(Reflect.apply(original, self, [input, init])).catch(fail);
    const method = (init.method ?? req?.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS' || !isApp(url.hostname)) return pass();
    const store = als.getStore();
    const conf = settings(store?.id);
    const query = [...url.searchParams]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const path = `${url.pathname}${query ? `?${query}` : ''}`;

    if (method === 'GET' || method === 'HEAD') {
      const key = `${method} ${url.host}${path}`;
      // 조회 스텁은 method 를 GET 으로 적은 것만 쓴다(method 없는 쓰기 스텁이 조회를 가로채지 않게). 빈 목록처럼 dev 데이터로 못 만드는 상태를 찍는다.
      const getStub = store && (conf.stubs ?? []).find((s) => s.method?.toUpperCase() === 'GET' && new RegExp(s.path ?? '.').test(url.pathname));
      if (getStub) {
        write({ kind: 'stub-get', method, path });
        return new Response(JSON.stringify(getStub.body ?? null), { status: getStub.status ?? 200, headers: { 'content-type': 'application/json' } });
      }
      if (store && conf.replay) {
        const list = loadReplay(conf.replay).get(key);
        if (list) {
          const r = list[Math.min(nextIndex(store.id, key), list.length - 1)];
          if (conf.record) appendFileSync(conf.record, `${JSON.stringify(r)}\n`);
          return new Response(NULL_BODY.has(r.status) ? null : r.enc === 'base64' ? Buffer.from(r.body, 'base64') : r.body, { status: r.status, headers: r.headers });
        }
        write({ kind: 'miss', method, path });
      }
      const res = await pass();
      // 글자 응답은 그대로, 이미지 등은 base64 로 남긴다(이미지 최적화가 받는 원본도 재생돼 외부 원본이 느리거나 실패해도 같다).
      if (store && conf.record && method === 'GET' && !NULL_BODY.has(res.status)) {
        const text = /json|text|xml|javascript/.test(res.headers.get('content-type') ?? '');
        const buf = Buffer.from(await res.clone().arrayBuffer().catch((e) => fail(e)));
        if (buf.length <= 10 << 20) appendFileSync(conf.record, `${JSON.stringify({ key, status: res.status, headers: keepHeaders(res.headers), ...(text ? { body: buf.toString('utf8') } : { enc: 'base64', body: buf.toString('base64') }) })}\n`);
      }
      return res;
    }

    // 로그인·토큰 갱신처럼 막으면 안 되는 경로는 기록하지 않고 그대로 보낸다.
    if (conf.pass.some((p) => new RegExp(p).test(url.pathname))) return pass();
    const mode = conf.mode ?? 'stub';
    const body = init.body ?? (req ? await req.clone().text() : undefined);
    write({ mode, method, path, body: await describe(body) });
    if (mode === 'forward') return pass();
    const stub = (conf.stubs ?? []).find((s) => (s.method ?? method).toUpperCase() === method && new RegExp(s.path ?? '.').test(url.pathname)) ?? {};
    const status = stub.status ?? 200;
    return new Response(NULL_BODY.has(status) || stub.body === undefined ? null : JSON.stringify(stub.body), { status, headers: { 'content-type': 'application/json' } });
  };
}
