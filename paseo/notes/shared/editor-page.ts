/*
 * 데스크톱 편집기 페이지. 같은 컴퓨터에서는 편집기 서버가 /editor 로 내주고, 편집기 서버(127.0.0.1)에 닿지 않는 화면
 * (Paseo 와 데몬이 다른 컴퓨터, 릴레이 접속)에서는 Paseo 화면이 remoteEditorDoc 으로 iframe srcdoc 을 만든다.
 * 원격 문서는 편집기 파일과 페이지 읽기·쓰기를 부모(Paseo 화면)에게 postMessage 로 부탁하고, 부모가 플러그인 RPC 로 대신한다.
 */

export const EDITOR_BODY = `<div id="status"></div>
<div id="page">
<textarea id="title" rows="1" placeholder="제목 없음" spellcheck="false"></textarea>
<div id="conflict" hidden><span id="conflict-text"></span><span class="actions"><button id="keep-theirs">바뀐 내용 보기</button><button id="keep-mine">내 내용으로 덮기</button></span></div>
<div id="editor"></div>
<pre id="raw" hidden></pre>
<div id="missing" hidden>이 페이지를 찾지 못했습니다. 다른 곳에서 지우거나 옮겼을 수 있습니다.<br><button id="close-missing">탭 닫기</button></div>
</div>`;

/** 원격 편집기가 부모에게 하는 부탁. asset: 편집기 파일 하나, api: 편집기 서버 /api 요청 하나. */
export type RemoteRequest = { kind: "asset"; name: string } | { kind: "api"; method: string; url: string; body?: string };

const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * 원격 편집기 srcdoc. 편집기 묶음은 청크로 나뉘어 있어(editor/build.mjs) blob 주소로 그대로 띄우면 "./chunk.js" 를 못 찾는다.
 * 그래서 파일을 받을 때 정적 import 는 먼저 받은 의존 청크의 blob 주소로, 동적 import 는 __notesImport 로 바꿔 쓴다(머메이드 같은 큰 청크는 쓸 때만 받는다).
 */
export function remoteEditorDoc(options: { entry: { js?: string; css?: string }; assets: string[]; params: string }) {
  const boot = `(function(){
var seq=0,pending={};
addEventListener("message",function(e){var d=e.data;if(e.source!==parent||!d||d.source!=="paseo-notes-host"||d.type!=="reply")return;var p=pending[d.id];if(!p)return;delete pending[d.id];if(d.ok)p[0](d.value);else p[1](new Error(d.error||"요청이 실패했습니다"))});
function ask(req){return new Promise(function(res,rej){var id=++seq;pending[id]=[res,rej];parent.postMessage({source:"paseo-notes",type:"remote",id:id,req:req},"*")})}
var names=new Set(${json(options.assets)}),urls={};
var ST=/\\b(from|import)\\s*"\\.\\/([\\w.-]+\\.js)"/g,DY=/\\bimport\\(\\s*"\\.\\/([\\w.-]+\\.js)"\\s*\\)/g;
function load(n){return urls[n]||(urls[n]=ask({kind:"asset",name:n}).then(function(a){var body=a.body,deps=[];body.replace(ST,function(m,k,d){if(names.has(d)&&deps.indexOf(d)<0)deps.push(d);return m});return Promise.all(deps.map(load)).then(function(list){var map={};deps.forEach(function(d,i){map[d]=list[i]});body=body.replace(ST,function(m,k,d){return map[d]?k+"\\""+map[d]+"\\"":m}).replace(DY,function(m,d){return names.has(d)?"__notesImport(\\""+d+"\\")":m});return URL.createObjectURL(new Blob([body],{type:"text/javascript"}))})}))}
window.__notesAsk=ask;
window.__notesParams=${json(options.params)};
window.__notesImport=function(n){return load(n).then(function(u){return import(u)})};
Promise.all([ask({kind:"asset",name:${json(options.entry.css)}}),load(${json(options.entry.js)})]).then(function(r){var s=document.createElement("style");s.textContent=r[0].body;document.head.appendChild(s);return import(r[1])}).catch(function(e){var el=document.getElementById("status");el.className="error";el.textContent="편집기를 불러오지 못했습니다: "+(e&&e.message||e)});
})();`;
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
</head>
<body>
${EDITOR_BODY}
<script>${boot}</script>
</body>
</html>`;
}
