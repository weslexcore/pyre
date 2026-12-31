// An artifact on paper. /admin/ask/artifacts/<id>/print draws the page in the
// same sandboxed frame as everywhere else (./artifact-frame) with these two
// added: styles that turn the dashboard's dark look into black on white, and
// a script that prints the frame's own document when the print page asks, so
// the browser breaks it into pages (a frame printed from outside is one tall
// picture, cut wherever the paper ends).
//
// A page that uses the frame's CSS variables is readable on white from the
// variables alone. One that wrote its own light text or dark panels is put
// right by the script (ink), which only touches what would not show, and
// opens boxes that scroll.
//
// Source text, not modules: they run inside the frame.

/** After the base styles, before the page's own. More specific than :root, so they hold. */
export const ARTIFACT_PRINT_CSS = `
html[data-pyre-print]{--pyre-black:#fff;--pyre-creme:#1c1b17;--pyre-gold:#8a6414;--pyre-muted-gold:#8a6a3a;--pyre-red:#b3391a;--pyre-sage:#55683f;--pyre-blue:#2f5f8c;--line:rgba(0,0,0,.25);--soft:rgba(0,0,0,.03);--muted:rgba(0,0,0,.62);color-scheme:light;-webkit-print-color-adjust:exact;print-color-adjust:exact}
html[data-pyre-print] body{display:flow-root;padding:0;background:#fff;color:var(--pyre-creme)}
html[data-pyre-print] .doc,html[data-pyre-print] .pyre-md{max-width:none}
html[data-pyre-print] .no-print{display:none!important}
html[data-pyre-print] .print-only{display:revert}
.pyre-printed{margin:0 0 1.2em;font-size:.72rem;color:var(--muted)}
html[data-pyre-print] input[type=checkbox]{appearance:none;-webkit-appearance:none;position:relative;border:1.5px solid var(--pyre-creme);border-radius:3px;background:#fff}
html[data-pyre-print] input[type=checkbox]:checked::before{content:"\\2713";position:absolute;inset:0;font:700 .85em/1 sans-serif;text-align:center}
@page{margin:.5in}
@media print{
button{display:none!important}
*{overflow:visible!important}
thead{display:table-header-group}
tr,.card,figure,img,svg,blockquote{break-inside:avoid}
h1,h2,h3,h4{break-after:avoid}
p,li{orphans:2;widows:2}
pre{white-space:pre-wrap}
}`;

/**
 * In the ordinary frame, which may not open the print dialog: a Print button
 * the page has of its own (window.print) asks for the printable copy instead.
 */
export const ARTIFACT_PRINT_ASK = `window.print=function(){parent.postMessage({type:'pyre:print'},'*')};`;

/**
 * Runs after the runtime, before the page. The browser's own print is kept
 * from the start, so a page with a function named print cannot take its place.
 * What becomes of a press is told to the print page (pyre:print-state), since
 * a dialog that does not open says nothing itself. The frame may open the print dialog here, which
 * comes with alert, confirm and prompt (one sandbox flag covers them all), so
 * those are taken away again.
 */
export const ARTIFACT_PRINT_RUNTIME = String.raw`(function(){
'use strict';
var dialog=window.print.bind(window),asked=false,waiting=false;
window.alert=window.confirm=window.prompt=function(){};
var DARK='#1c1b17',SIDES=['top','right','bottom','left'];
function shade(c){
  var m=/^rgba?\(([^)]+)\)/.exec(c||'');if(!m)return null;
  var p=m[1].split(/[\s,\/]+/).map(Number);
  return {light:(.2126*p[0]+.7152*p[1]+.0722*p[2])/255,alpha:p.length>3?p[3]:1};
}
function set(el,name,value){el.style.setProperty(name,value,'important')}
function ink(){
  Array.prototype.forEach.call(document.body.querySelectorAll('*'),function(el){
    if(!el.style)return;
    var s=getComputedStyle(el),c=shade(s.color);
    if(el.ownerSVGElement){
      var f=shade(s.fill),k=shade(s.stroke),text=/^(text|tspan)$/i.test(el.tagName);
      if(f&&f.alpha>0&&f.light>(text?.55:.85))set(el,'fill',f.alpha<.9?'var(--muted)':DARK);
      else if(f&&f.alpha>.5&&f.light<.25&&el.tagName.toLowerCase()==='rect')set(el,'fill','transparent');
      if(k&&k.alpha>0&&k.light>.85)set(el,'stroke',k.alpha<.5?'var(--line)':DARK);
      return;
    }
    // Paper does not scroll: a box that does is opened to its full height.
    if(/auto|scroll/.test(s.overflowY)&&el.scrollHeight>el.clientHeight+1){set(el,'max-height','none');set(el,'height','auto')}
    var b=shade(s.backgroundColor);
    if(b&&b.alpha>.5&&b.light<.25)set(el,'background-color','transparent');
    if(c&&c.alpha>0&&c.light>.55)set(el,'color',c.alpha<.9?'var(--muted)':DARK);
    SIDES.forEach(function(side){
      var edge=shade(s.getPropertyValue('border-'+side+'-color'));
      if(edge&&edge.alpha>0&&edge.light>.85&&parseFloat(s.getPropertyValue('border-'+side+'-width'))>0)set(el,'border-'+side+'-color','var(--line)');
    });
  });
}
function tell(state){parent.postMessage({type:'pyre:print-state',state:state},'*')}
function ask(tries){
  // What the page is still reading belongs on the paper: wait for it, ten seconds at most.
  if(window.pyre.busy()&&tries>0){setTimeout(function(){ask(tries-1)},200);return}
  waiting=false;asked=false;ink();tell('opening');dialog();
  setTimeout(function(){if(!asked)tell('failed')},1500);
}
function press(){
  if(waiting)return;
  waiting=true;if(window.pyre.busy())tell('waiting');ask(50);
}
window.print=press;
addEventListener('beforeprint',function(){asked=true});
addEventListener('message',function(e){if(e.source===parent&&e.data&&e.data.type==='pyre:print')press()});
addEventListener('DOMContentLoaded',function(){
  var soon=null;
  ink();
  new MutationObserver(function(){if(soon)return;soon=setTimeout(function(){soon=null;ink()},50)}).observe(document.body,{childList:true,characterData:true,subtree:true});
});
})();`;
