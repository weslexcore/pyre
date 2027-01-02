// The frame an artifact is drawn in. An artifact is a page the agent wrote:
// its markup and scripts are never trusted, whoever asked for them. So it
// runs two frames deep, with nothing of the dashboard within reach:
//
//   dashboard page (ArtifactFrame)
//     └ shell: /api/admin/agent-artifact-frame, our own static page, served
//       with ARTIFACT_CSP
//         └ the artifact: a srcdoc frame, sandbox="allow-scripts" only
//
// The sandbox gives the artifact an origin of its own: no cookies, no
// storage, no reaching into the dashboard, no popups, no forms. The shell's
// policy, which a srcdoc frame inherits, takes away the network: no fetch,
// no outside scripts, styles, fonts or images, and (frame-src 'none') the
// frame cannot be navigated anywhere either, which is the one way out a
// sandbox alone leaves open. What a page shows it must carry or ask for.
//
// Asking is one message: pyre.read(source, input). The shell relays it to
// the dashboard page, which makes the read through
// /api/admin/agent-artifacts (lib/pyre-agent/artifact-data) and passes the
// answer back down. Changing something is one message too:
// pyre.write(kind, input), a change of the same kinds Pyre Agent proposes,
// made as the person looking and confirmed by them on the dashboard page
// (outside the frame) unless their auto-approve covers it. Links are messages too:
// the dashboard page decides whether to follow one.
//
// The print page draws the same two frames, with one difference: there the
// artifact's sandbox also has allow-modals, without which a frame cannot open
// the print dialog. Everything else above holds (./artifact-print).
//
// Pure strings, client-bundle-safe; exported for tests.

import { ARTIFACT_MARKDOWN_SOURCE, ARTIFACT_MARKDOWN_WIRING } from './artifact-markdown';
import { ARTIFACT_PRINT_ASK, ARTIFACT_PRINT_CSS, ARTIFACT_PRINT_RUNTIME } from './artifact-print';

/** The shell's policy, inherited by the artifact inside it. */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/** Where the shell is served from. */
export const ARTIFACT_SHELL_URL = '/api/admin/agent-artifact-frame';

/** The styles every artifact starts from: the dashboard's colors and a few building blocks. */
export const ARTIFACT_BASE_CSS =
  ':root{--pyre-black:#23221c;--pyre-creme:#f5f1e9;--pyre-gold:#dbb155;--pyre-muted-gold:#cda56a;--pyre-red:#d9603b;--pyre-sage:#8fa07a;--pyre-blue:#6f9bc4;--line:rgba(255,255,255,.12);--soft:rgba(255,255,255,.05);--muted:rgba(245,241,233,.6);color-scheme:dark}\n*{box-sizing:border-box}\nhtml{-webkit-text-size-adjust:100%}\nbody{margin:0;padding:20px;background:var(--pyre-black);color:var(--pyre-creme);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}\nh1,h2,h3,h4{line-height:1.25;margin:1.4em 0 .5em;font-weight:600}\nh1{font-size:1.6rem;margin-top:0}h2{font-size:1.2rem}h3{font-size:1rem}\nh4{font:600 .7rem/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}\np,ul,ol{margin:.6em 0}\na{color:var(--pyre-gold)}\nhr{border:0;border-top:1px solid var(--line);margin:1.5em 0}\ntable{width:100%;border-collapse:collapse;font-size:.9rem}\nth,td{text-align:left;padding:.45em .6em;border-bottom:1px solid var(--line);vertical-align:top}\nth{font:600 .68rem/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}\ntd.num,th.num{text-align:right;font-variant-numeric:tabular-nums}\nbutton,select,input{font:inherit;color:inherit;background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:.35em .7em}\nbutton{cursor:pointer}button:hover{border-color:rgba(255,255,255,.3)}\ncode{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.88em}\n.doc{max-width:46rem;margin:0 auto}\n.grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr))}\n.card{border:1px solid var(--line);background:var(--soft);border-radius:10px;padding:14px 16px}\n.stat .label{font:600 .68rem/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}\n.stat .value{font-size:1.7rem;font-weight:600;line-height:1.2;margin-top:.15em;font-variant-numeric:tabular-nums}\n.stat .delta{font-size:.8rem;color:var(--muted)}\n.up{color:var(--pyre-sage)}.down{color:var(--pyre-red)}.gold{color:var(--pyre-gold)}.muted{color:var(--muted)}\n.pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:.05em .6em;font-size:.75rem}\n.row{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}\n.pyre-chart{width:100%;height:auto;display:block}\n.print-only{display:none}\n.pyre-legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:.78rem;color:var(--muted);margin-top:6px}\n.pyre-legend i{display:inline-block;width:.7em;height:.7em;border-radius:2px;margin-right:.4em}\ninput[type=checkbox]{width:1.05em;height:1.05em;padding:0;margin:0 .5em 0 0;vertical-align:-.15em;accent-color:var(--pyre-gold);cursor:pointer}\ninput[type=checkbox]:disabled{cursor:default}\npre{background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow-x:auto;font-size:.85rem}\nblockquote{margin:.8em 0;padding:.1em 1em;border-left:3px solid var(--pyre-gold);color:var(--muted)}\n.pyre-md{max-width:46rem}\n.pyre-md ul,.pyre-md ol{padding-left:1.4em}\n.pyre-md li{margin:.25em 0}\n.pyre-md li.task{list-style:none;margin-left:-1.4em}\n.pyre-md li.task label{cursor:pointer}\n.pyre-md li.task input:checked+span{color:var(--muted);text-decoration:line-through}';

/**
 * window.pyre inside an artifact: read (live data), write (a change, as the
 * person looking), live (run now and again
 * on a timer and on Refresh), format, and chart (a small SVG bar or line
 * chart). Also reports the page's height, its errors and its link clicks.
 */
export const ARTIFACT_RUNTIME =
  "(function(){\n'use strict';\nvar pending=new Map(),seq=0,renders=[],timer=null,period=0;\nfunction send(m){try{parent.postMessage(m,'*')}catch(e){}}\nfunction report(e){send({type:'pyre:error',message:String(e&&e.message||e).slice(0,500)})}\nfunction run(fn){try{Promise.resolve(fn()).catch(report)}catch(e){report(e)}}\nfunction runAll(){renders.forEach(run)}\naddEventListener('message',function(e){\n  if(e.source!==parent)return;var m=e.data||{};\n  if(m.type==='pyre:data'){var p=pending.get(m.id);if(!p)return;pending.delete(m.id);if(m.ok)p.resolve(m.data);else p.reject(new Error(m.error||'The read failed'))}\n  else if(m.type==='pyre:refresh')runAll();\n});\naddEventListener('error',function(e){report(e.error||e.message)});\naddEventListener('unhandledrejection',function(e){report(e.reason)});\nfunction read(source,input){return new Promise(function(resolve,reject){var id=++seq;pending.set(id,{resolve:resolve,reject:reject});send({type:'pyre:read',id:id,source:String(source),input:input&&typeof input==='object'?input:{}})})}\nfunction write(kind,input){return new Promise(function(resolve,reject){var id=++seq;pending.set(id,{resolve:resolve,reject:reject});send({type:'pyre:write',id:id,kind:String(kind),input:input&&typeof input==='object'?input:{}})})}\nfunction live(fn,opts){\n  var every=Math.max(15,Number(opts&&opts.every)||60);renders.push(fn);\n  if(!period||every<period){period=every;if(timer)clearInterval(timer);timer=setInterval(function(){if(!document.hidden)runAll()},period*1000)}\n  run(fn);\n}\ndocument.addEventListener('visibilitychange',function(){if(!document.hidden&&renders.length)runAll()});\ndocument.addEventListener('click',function(e){\n  var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;\n  var href=a.getAttribute('href')||'';e.preventDefault();\n  if(href.charAt(0)==='#'){var t=document.getElementById(href.slice(1));if(t)t.scrollIntoView({behavior:'smooth'});return}\n  send({type:'pyre:open',href:href});\n});\nfunction measure(){if(document.body)send({type:'pyre:height',height:Math.ceil(document.body.getBoundingClientRect().height)})}\naddEventListener('DOMContentLoaded',function(){\n  if(window.ResizeObserver)new ResizeObserver(measure).observe(document.body);\n  measure();send({type:'pyre:ready'});\n});\nvar nf=new Intl.NumberFormat('en-US',{maximumFractionDigits:1});\nvar cf=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});\nvar mf=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});\nvar format={\n  number:function(n){return n==null||isNaN(n)?'–':nf.format(n)},\n  currency:function(n){return n==null||isNaN(n)?'–':cf.format(n)},\n  money:function(n){return n==null||isNaN(n)?'–':mf.format(n)},\n  percent:function(n){return n==null||isNaN(n)?'–':nf.format(n)+'%'},\n  date:function(d){if(!d)return '–';var s=String(d);var x=new Date(s.length===10?s+'T12:00:00':s);return isNaN(x)?s:x.toLocaleDateString('en-US',{month:'short',day:'numeric'})}\n};\nvar COLORS=['gold','sage','blue','red','muted-gold','creme'].map(function(c){return 'var(--pyre-'+c+')'});\nfunction svg(tag,attrs,text){var n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(var k in attrs)n.setAttribute(k,attrs[k]);if(text!=null)n.textContent=text;return n}\nfunction chart(target,spec){\n  var el=typeof target==='string'?document.querySelector(target):target;if(!el)throw new Error('pyre.chart: no element '+target);\n  spec=spec||{};var labels=spec.labels||[],series=(spec.series||[]).map(function(s,i){return{name:s.name||'',color:s.color||COLORS[i%COLORS.length],values:(s.values||[]).map(function(v){return v==null||isNaN(v)?null:Number(v)})}});\n  var fmt=format[spec.format]||format.number,W=640,H=spec.height||240,L=56,R=10,T=10,B=26,pw=W-L-R,ph=H-T-B,n=labels.length;\n  var all=[];series.forEach(function(s){s.values.forEach(function(v){if(v!=null)all.push(v)})});\n  var max=Math.max.apply(null,all.concat([0])),min=Math.min.apply(null,all.concat([0]));if(max===min)max=min+1;\n  var y=function(v){return T+ph-(v-min)/(max-min)*ph};\n  var root=svg('svg',{viewBox:'0 0 '+W+' '+H,class:'pyre-chart',role:'img','aria-label':spec.title||'Chart'});\n  for(var i=0;i<=4;i++){var v=min+(max-min)*i/4,yy=y(v);root.appendChild(svg('line',{x1:L,x2:W-R,y1:yy,y2:yy,stroke:'var(--line)'}));root.appendChild(svg('text',{x:L-6,y:yy+4,'text-anchor':'end','font-size':11,fill:'var(--muted)'},fmt(v)))}\n  var step=Math.max(1,Math.ceil(n/8)),slot=n?pw/n:pw;\n  labels.forEach(function(l,i){if(i%step)return;root.appendChild(svg('text',{x:L+slot*i+slot/2,y:H-8,'text-anchor':'middle','font-size':11,fill:'var(--muted)'},String(l)))});\n  series.forEach(function(s,si){\n    if(spec.type==='line'){\n      var d='',pen=false;s.values.forEach(function(v,i){if(v==null){pen=false;return}d+=(pen?'L':'M')+(L+slot*i+slot/2)+' '+y(v)+' ';pen=true});\n      root.appendChild(svg('path',{d:d,fill:'none',stroke:s.color,'stroke-width':2,'stroke-linejoin':'round'}));\n      s.values.forEach(function(v,i){if(v==null)return;var c=svg('circle',{cx:L+slot*i+slot/2,cy:y(v),r:3,fill:s.color});c.appendChild(svg('title',{},(s.name?s.name+', ':'')+labels[i]+': '+fmt(v)));root.appendChild(c)});\n    }else{\n      var bw=slot*.72/series.length;\n      s.values.forEach(function(v,i){if(v==null)return;var top=y(Math.max(v,0)),bot=y(Math.min(v,0));var r=svg('rect',{x:L+slot*i+slot*.14+bw*si,y:top,width:Math.max(1,bw-1),height:Math.max(1,bot-top),rx:2,fill:s.color});r.appendChild(svg('title',{},(s.name?s.name+', ':'')+labels[i]+': '+fmt(v)));root.appendChild(r)});\n    }\n  });\n  el.textContent='';el.appendChild(root);\n  if(series.length>1){var lg=document.createElement('div');lg.className='pyre-legend';series.forEach(function(s){var item=document.createElement('span'),dot=document.createElement('i');dot.style.background=s.color;item.appendChild(dot);item.appendChild(document.createTextNode(s.name));lg.appendChild(item)});el.appendChild(lg)}\n}\n" +
  ARTIFACT_MARKDOWN_SOURCE +
  ARTIFACT_MARKDOWN_WIRING +
  'window.pyre={read:read,write:write,live:live,refresh:runAll,format:format,chart:chart,markdown:markdown,busy:function(){return pending.size>0}};\n})();';

const SHELL_SCRIPT =
  "(function(){\nvar inner=null;\naddEventListener('message',function(e){\n  if(e.source===parent){\n    if(e.origin!==location.origin)return;var m=e.data||{};\n    if(m.type==='pyre:render'){\n      if(inner)inner.remove();\n      inner=document.createElement('iframe');\n      inner.setAttribute('sandbox',m.print===true?'allow-scripts allow-modals':'allow-scripts');\n      document.documentElement.style.background=document.body.style.background=m.print===true?'#fff':'';\n      inner.setAttribute('title','Artifact');\n      inner.srcdoc=String(m.doc||'');\n      document.body.appendChild(inner);\n    }else if(inner&&inner.contentWindow){inner.contentWindow.postMessage(m,'*')}\n  }else if(inner&&e.source===inner.contentWindow){parent.postMessage(e.data,location.origin)}\n});\n})();";

/** The shell page: relays messages between the dashboard page and the artifact, and nothing else. */
export const ARTIFACT_SHELL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Artifact</title>
<style>html,body{margin:0;height:100%;background:#23221c}iframe{display:block;border:0;width:100%;height:100%}</style>
</head>
<body>
<script>${SHELL_SCRIPT}</script>
</body>
</html>`;

/** Text for the document's own markup (a title a person or the agent chose). */
function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** What the print page adds to an artifact: its name, and when it was printed, as words. */
export interface ArtifactPrinting {
  title: string;
  printedOn: string;
}

/**
 * The document an artifact's page becomes: the policy again, the base styles,
 * the runtime, then the page. `canEdit` (its owner is looking) makes the
 * checkboxes of its markdown task lists live; the route checks again.
 * `printing` makes it the copy for paper (./artifact-print).
 */
export function artifactDocument(
  html: string,
  canEdit = false,
  printing: ArtifactPrinting | null = null
): string {
  const title = printing ? escapeText(printing.title) : '';
  return `<!doctype html>
<html lang="en"${canEdit ? ' data-pyre-edit' : ''}${printing ? ' data-pyre-print' : ''}>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
${printing ? `<title>${title}</title>\n` : ''}<style>${ARTIFACT_BASE_CSS}${printing ? ARTIFACT_PRINT_CSS : ''}</style>
<script>${ARTIFACT_RUNTIME}</script>
<script>${printing ? ARTIFACT_PRINT_RUNTIME : ARTIFACT_PRINT_ASK}</script>
</head>
<body>
${printing ? `<p class="pyre-printed">${title} · Printed ${escapeText(printing.printedOn)}</p>\n` : ''}${html}
</body>
</html>`;
}

const PRINT_STATES = ['waiting', 'opening', 'failed'] as const;
/** After a press of Print: waiting for live data, asking the browser, or no dialog came. */
export type ArtifactPrintState = (typeof PRINT_STATES)[number];

/** Messages the artifact sends up (through the shell). */
export type ArtifactMessage =
  | { type: 'pyre:ready' }
  | { type: 'pyre:read'; id: number; source: string; input: Record<string, unknown> }
  | { type: 'pyre:write'; id: number; kind: string; input: Record<string, unknown> }
  | { type: 'pyre:height'; height: number }
  | { type: 'pyre:error'; message: string }
  | { type: 'pyre:open'; href: string }
  | { type: 'pyre:print' }
  | { type: 'pyre:print-state'; state: ArtifactPrintState }
  | { type: 'pyre:task'; block: number; index: number; checked: boolean };

/** Read an untrusted message from the frame; null for anything else. */
export function parseArtifactMessage(data: unknown): ArtifactMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  switch (m.type) {
    case 'pyre:ready':
    case 'pyre:print':
      return { type: m.type };
    case 'pyre:print-state': {
      const state = PRINT_STATES.find((known) => known === m.state);
      return state ? { type: m.type, state } : null;
    }
    case 'pyre:read':
      if (typeof m.id !== 'number' || typeof m.source !== 'string' || m.source.length > 60) {
        return null;
      }
      return {
        type: 'pyre:read',
        id: m.id,
        source: m.source,
        input:
          m.input && typeof m.input === 'object' && !Array.isArray(m.input)
            ? (m.input as Record<string, unknown>)
            : {},
      };
    case 'pyre:write':
      if (typeof m.id !== 'number' || typeof m.kind !== 'string' || m.kind.length > 60) {
        return null;
      }
      return {
        type: 'pyre:write',
        id: m.id,
        kind: m.kind,
        input:
          m.input && typeof m.input === 'object' && !Array.isArray(m.input)
            ? (m.input as Record<string, unknown>)
            : {},
      };
    case 'pyre:height':
      return typeof m.height === 'number' && Number.isFinite(m.height)
        ? { type: 'pyre:height', height: Math.max(0, Math.min(20000, Math.round(m.height))) }
        : null;
    case 'pyre:error':
      return typeof m.message === 'string'
        ? { type: 'pyre:error', message: m.message.slice(0, 500) }
        : null;
    case 'pyre:open':
      return typeof m.href === 'string' && m.href.length <= 2000
        ? { type: 'pyre:open', href: m.href }
        : null;
    case 'pyre:task': {
      const whole = (n: unknown, max: number): n is number =>
        typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max;
      return whole(m.block, 200) && whole(m.index, 5000) && typeof m.checked === 'boolean'
        ? { type: 'pyre:task', block: m.block, index: m.index, checked: m.checked }
        : null;
    }
    default:
      return null;
  }
}

/**
 * Where a link clicked inside an artifact may lead. A dashboard address is
 * followed; an http(s) link is offered to the person first (the page that
 * asked is not trusted, and an address can carry what the page read);
 * anything else is dropped.
 */
/**
 * Pyre Agent asks a `?q=` it is opened with as soon as the page loads, as
 * whoever is viewing. A link inside an artifact (whose markup may come from
 * someone else, or from a page the agent read) must never do that, so the
 * question is dropped from any link to the Pyre Agent pages.
 */
function withoutAutoAsk(url: string): string {
  const parsed = new URL(url, 'https://dashboard.invalid');
  if (!/^\/admin\/ask(\/|$)/.test(parsed.pathname) || !parsed.searchParams.has('q')) return url;
  parsed.searchParams.delete('q');
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function artifactLinkTarget(
  href: string
): { kind: 'dashboard'; url: string } | { kind: 'external'; url: string } | null {
  const url = href.trim();
  if ((url === '/admin' || /^\/admin[/?#]/.test(url)) && !/[\s\\]/.test(url)) {
    return { kind: 'dashboard', url: withoutAutoAsk(url) };
  }
  if (/^https?:\/\/[^\s]+$/i.test(url)) return { kind: 'external', url };
  return null;
}
