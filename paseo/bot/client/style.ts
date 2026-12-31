/** 유령과 말풍선의 스타일. shadow root 안이라 앱의 스타일과 섞이지 않는다. 색 변수는 web.ts 가 테마에서 넣는다. */
export const CSS = `
:host{all:initial;position:fixed;inset:0;pointer-events:none;z-index:900;font:var(--size)/1.5 var(--font);color:var(--fg);word-break:keep-all;overflow-wrap:anywhere}
*{box-sizing:border-box;margin:0}
[hidden]{display:none!important}
.bot{position:absolute;left:0;top:0;width:var(--w);padding:0;border:0;background:none;pointer-events:auto;cursor:pointer;touch-action:none;transform:translate(var(--x),var(--y));-webkit-tap-highlight-color:transparent}
.bot.fly{transition:transform .9s cubic-bezier(.45,0,.25,1)}
.bot svg{display:block;width:100%;overflow:visible}
.bot:focus-visible{outline:2px solid var(--c2);outline-offset:4px;border-radius:16px}
svg *{transform-box:fill-box}.k{transform-box:view-box}
.a{stop-color:var(--c1);transition:stop-color .5s}.b{stop-color:var(--c2);transition:stop-color .5s}.c2{fill:var(--c2);transition:fill .5s}
.body{transform-origin:50% 60%;animation:fl 3s ease-in-out infinite}
.sheet{transform-origin:50% 0}
.light .sheet{filter:drop-shadow(0 0 1px var(--c2)) drop-shadow(0 0 1px var(--c2))}
.light .glow{filter:saturate(1.5)}
.lan{transform-origin:50% 0;animation:sw 2.4s ease-in-out infinite}
.shd{transform-origin:center;animation:sh 3s ease-in-out infinite;transition:opacity .4s}
.away .shd{opacity:0}
.armL{transform-origin:100% 50%}
.blink{transform-origin:center;animation:blink 4.2s infinite}
.glow{transform-origin:center;animation:fk 3.4s ease-in-out infinite}
.glow,.lit{opacity:1;transition:opacity .5s}
.tear{animation:tr 1.5s ease-in infinite}
.zz{position:absolute;right:2%;top:-6%;font-weight:700;color:var(--muted);opacity:0}
[data-mood=sleep] .zz{animation:zz 2.6s infinite}.zz+.zz{right:-8%;top:-16%;animation-delay:1.1s!important}
[data-mood=busy] .body,[data-mood=op] .body{animation-duration:1.6s}
[data-mood=op] .sheet{animation:jl .5s ease-in-out infinite}
[data-mood=back] .armL,.calling .armL{animation:wv .5s infinite}
[data-mood=turn] .glow,[data-mood=mem] .glow,[data-mood=op] .glow{animation-duration:1.3s}
[data-mood=fail] .body{animation:none;transform:translateY(5px) rotate(-8deg)}
[data-mood=tired] .body,[data-mood=sleep] .body{animation:pf 3.4s ease-in-out infinite}
[data-mood=tired] .glow,[data-mood=sleep] .glow,[data-mood=tired] .lit,[data-mood=sleep] .lit{animation:none;opacity:0}
[data-mood=merge] .body{animation:sp .9s cubic-bezier(.4,0,.4,1) 2}
.still *{animation-play-state:paused!important}
.fx{position:absolute;left:0;top:0;font-size:15px;animation:up 1s ease-out forwards}
.bub{--c-a:color-mix(in srgb,var(--c2) var(--tint),var(--up));--c-b:color-mix(in srgb,var(--c1) 6%,var(--up));position:absolute;left:0;top:0;width:max-content;max-width:min(320px,calc(100vw - 24px));max-height:min(440px,calc(100vh - 24px));display:flex;flex-direction:column;gap:10px;padding:15px 18px;border-radius:30px 26px 32px 28px/28px 32px 26px 30px;pointer-events:auto;
background:linear-gradient(155deg,var(--c-a),var(--c-b) 70%);filter:drop-shadow(0 6px 14px #0000002b);
opacity:0;translate:var(--bx) var(--by);scale:.8;transform-origin:var(--ox) var(--oy);transition:opacity .16s,scale .16s,translate .3s cubic-bezier(.3,1.3,.5,1),visibility .16s;visibility:hidden}
.light .bub{--c-b:color-mix(in srgb,var(--c2) 13%,var(--up))}
.bub.talk{width:min(320px,calc(100vw - 24px))}
.bub.on{opacity:1;visibility:visible;scale:1;transition:opacity .14s,translate .3s cubic-bezier(.3,1.3,.5,1),visibility 0s;animation:jelly .55s ease-out}
.bub::before,.bub::after{content:"";position:absolute;border-radius:50%;pointer-events:none}
.bub::before{width:20px;height:20px;left:calc(var(--tx) - 10px);top:calc(var(--ty) - 10px);background:linear-gradient(155deg,color-mix(in srgb,var(--c-b) var(--t0),var(--c-a)),color-mix(in srgb,var(--c-b) var(--t2),var(--c-a)))}
.bub::after{--tc:color-mix(in srgb,var(--c-b) var(--t1),var(--c-a));width:8px;height:8px;left:calc(var(--tx) + var(--mx) - 4px);top:calc(var(--ty) + var(--my) - 4px);background:var(--tc);box-shadow:var(--ex) var(--ey) 0 -1.5px var(--tc)}
.scroll{overflow-y:auto;min-height:0;display:flex;flex-direction:column;gap:8px;scrollbar-width:thin}
.text{white-space:pre-wrap;user-select:text;-webkit-user-select:text}
.ask{color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.step{display:flex;gap:8px;align-items:center;color:var(--muted)}
.step i{width:10px;height:10px;flex:none;border-radius:50%;background:var(--c2)}
.step.now{color:var(--fg)}.step.now i{background:none;border:2px solid var(--c2);border-right-color:transparent;animation:spin 1s linear infinite}
.acts{display:flex;flex-wrap:wrap;gap:6px}
button.act{font:inherit;min-height:32px;padding:4px 14px;border:0;border-radius:18px;background:color-mix(in srgb,var(--fg) 9%,transparent);color:var(--fg);cursor:pointer;text-align:left;transition:scale .12s}
button.act:active{scale:.94}
button.act:hover{background:color-mix(in srgb,var(--fg) 16%,transparent)}
button.act.main{background:var(--fg);color:var(--up)}button.act.main:hover{opacity:.85}
button.act.quiet{background:none;color:var(--muted);padding:4px 8px}button.act.quiet:hover{color:var(--fg);background:color-mix(in srgb,var(--fg) 9%,transparent)}
button.act[aria-pressed=true]{background:color-mix(in srgb,var(--c2) 45%,transparent)}
button.act small{display:block;color:var(--muted);font-size:.88em}
button.act:focus-visible{outline:2px solid var(--c2);outline-offset:1px}
.row{display:flex;gap:6px;align-items:flex-end}
::slotted(textarea){all:unset!important;box-sizing:border-box!important;flex:1!important;min-width:0!important;font:inherit!important;color:var(--fg)!important;white-space:pre-wrap!important;overflow-wrap:anywhere!important;overflow-y:auto!important;border-radius:17px!important;padding:6px 14px!important;min-height:32px!important;max-height:120px!important;background:color-mix(in srgb,var(--fg) 8%,transparent)!important;field-sizing:content!important;pointer-events:auto!important}
::slotted(textarea:focus){background:color-mix(in srgb,var(--fg) 14%,transparent)!important}
::slotted(textarea)::placeholder{color:var(--muted)!important;opacity:1!important}
.foot{display:flex;align-items:center;margin:-2px -6px -4px}.foot span{flex:1;color:var(--muted);padding-left:6px;font-size:.92em}
.compact button.act,.compact ::slotted(textarea){min-height:40px!important}.compact ::slotted(textarea){font-size:16px!important;padding-block:8px!important}
@keyframes jelly{0%{scale:.55 .45}35%{scale:1.05 .94}58%{scale:.97 1.04}78%{scale:1.015 .985}100%{scale:1}}
@keyframes fl{0%,100%{transform:translateY(0) rotate(-2deg)}50%{transform:translateY(-6px) rotate(2deg)}}
@keyframes sh{50%{transform:scaleX(.75)}}@keyframes sw{0%,100%{transform:rotate(-9deg)}50%{transform:rotate(9deg)}}
@keyframes wv{0%,100%{transform:rotate(10deg)}50%{transform:rotate(65deg)}}@keyframes sp{to{transform:rotate(1turn)}}@keyframes spin{to{transform:rotate(1turn)}}
@keyframes jl{50%{transform:scale(1.03,.96)}}@keyframes pf{0%,100%{transform:translateY(8px) scale(1.04,.92)}50%{transform:translateY(6px) scale(1,.97)}}
@keyframes blink{0%,94%,100%{transform:scaleY(1)}97%{transform:scaleY(.1)}}
@keyframes fk{0%,100%{opacity:.85;transform:scale(.96)}35%{opacity:1;transform:scale(1.05)}55%{opacity:.8;transform:scale(.98)}75%{opacity:.96;transform:scale(1.03)}}
@keyframes tr{0%{opacity:0;transform:translateY(-3px)}30%{opacity:1}100%{opacity:0;transform:translateY(15px)}}
@keyframes zz{0%{opacity:0;transform:translate(0,4px)}40%{opacity:1}100%{opacity:0;transform:translate(8px,-14px)}}
@keyframes up{from{transform:translate(var(--fx),var(--fy))}to{transform:translate(calc(var(--fx) + var(--dx)),calc(var(--fy) - 60px)) rotate(var(--r));opacity:0}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;
