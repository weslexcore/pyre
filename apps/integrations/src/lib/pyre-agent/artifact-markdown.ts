// Markdown inside an artifact. A page can carry markdown instead of markup:
// each <script type="text/markdown"> block is drawn where it sits, and
// pyre.markdown(element, text) draws text a script built. Headings, lists,
// tables, quotes, code, links, and task lists ("- [ ] ..."), whose checkboxes
// are live: when the artifact's owner ticks one in a markdown block, the tick
// is written back into the block's own text (toggleArtifactTask in
// ./artifact-types, through /api/admin/agent-artifacts), so the page, the
// agent and everyone it is shared with read the same "[x]".
//
// It runs inside the sandboxed frame, so it is source text, not a module,
// and it has no library to lean on (the frame has no network). The renderer
// escapes everything it is given: markdown cannot add markup or script, and
// a link leads only where an artifact's links may (http, mailto, /admin, #).
//
// The task counting here and in toggleArtifactTask must agree: a task is a
// list line outside a code fence, numbered from 0 in the order they appear.
// artifacts.test.ts runs both over the same text.

/** function pyreMarkdown(text) → { html, tasks }. Pure: no DOM. */
export const ARTIFACT_MARKDOWN_SOURCE = String.raw`
function pyreMarkdown(src){
  var esc=function(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')};
  var okUrl=function(u){return /^(https?:\/\/|mailto:|\/admin(\/|\?|#|$)|#)/i.test(u)};
  function inline(s){
    var codes=[];
    s=s.replace(/\x60([^\x60]+)\x60/g,function(_,c){codes.push(c);return '\x00'+(codes.length-1)+'\x00'});
    s=esc(s);
    s=s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,function(m,t,u){return okUrl(u)?'<a href="'+u+'">'+t+'</a>':t});
    s=s.replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/~~([^~]+)~~/g,'<del>$1</del>');
    s=s.replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g,'$1<em>$2</em>').replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g,'$1<em>$2</em>');
    return s.replace(/\x00(\d+)\x00/g,function(_,i){return '<code>'+esc(codes[+i])+'</code>'});
  }
  var FENCE=/^\s*(\x60\x60\x60|~~~)/,LIST=/^(\s*)([-*+]|\d+[.)])\s+(.*)$/,TASK=/^\[( |x|X)\]\s(.*)$/,RULE=/^\s*([-*_])(\s*\1){2,}\s*$/,HEAD=/^(#{1,4})\s+(.*?)\s*#*$/,QUOTE=/^\s*>/,SEP=/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  var cells=function(l){return l.trim().replace(/^\||\|$/g,'').split('|').map(function(c){return c.trim()})};
  var lines=String(src).replace(/\r\n?/g,'\n').split('\n'),out=[],i=0,task=0;
  while(i<lines.length){
    var line=lines[i];
    if(FENCE.test(line)){var buf=[];i++;while(i<lines.length&&!FENCE.test(lines[i]))buf.push(lines[i++]);i++;out.push('<pre><code>'+esc(buf.join('\n'))+'</code></pre>');continue}
    if(!line.trim()){i++;continue}
    if(LIST.test(line)&&!RULE.test(line)){
      var stack=[],html='';
      while(i<lines.length){
        var m=RULE.test(lines[i])?null:LIST.exec(lines[i]);
        if(!m){if(lines[i].trim()&&/^\s+/.test(lines[i])&&!FENCE.test(lines[i])&&!RULE.test(lines[i])){html+=' '+inline(lines[i].trim());i++;continue}break}
        var indent=m[1].replace(/\t/g,'  ').length,type=/\d/.test(m[2])?'ol':'ul';
        while(stack.length>1&&indent<stack[stack.length-1].indent)html+='</li></'+stack.pop().type+'>';
        if(!stack.length||indent>stack[stack.length-1].indent){stack.push({indent:indent,type:type});html+='<'+type+'>'}else html+='</li>';
        var t=TASK.exec(m[3]);
        html+=t?'<li class="task"><label><input type="checkbox" data-task="'+(task++)+'"'+(t[1]===' '?'':' checked')+'> <span>'+inline(t[2])+'</span></label>':'<li>'+inline(m[3]);
        i++;
      }
      while(stack.length)html+='</li></'+stack.pop().type+'>';
      out.push(html);continue}
    var h=HEAD.exec(line);if(h){out.push('<h'+h[1].length+'>'+inline(h[2])+'</h'+h[1].length+'>');i++;continue}
    if(RULE.test(line)){out.push('<hr>');i++;continue}
    if(QUOTE.test(line)){var q=[];while(i<lines.length&&QUOTE.test(lines[i]))q.push(inline(lines[i++].replace(/^\s*>\s?/,'')));out.push('<blockquote><p>'+q.join('<br>')+'</p></blockquote>');continue}
    if(line.indexOf('|')>=0&&i+1<lines.length&&SEP.test(lines[i+1])){
      var head=cells(line),rows=[];i+=2;
      while(i<lines.length&&lines[i].trim()&&lines[i].indexOf('|')>=0&&!LIST.test(lines[i]))rows.push(cells(lines[i++]));
      out.push('<table><thead><tr>'+head.map(function(c){return '<th>'+inline(c)+'</th>'}).join('')+'</tr></thead><tbody>'+rows.map(function(r){return '<tr>'+r.map(function(c){return '<td>'+inline(c)+'</td>'}).join('')+'</tr>'}).join('')+'</tbody></table>');continue}
    var p=[inline(line)];i++;
    while(i<lines.length&&lines[i].trim()&&!LIST.test(lines[i])&&!HEAD.test(lines[i])&&!QUOTE.test(lines[i])&&!FENCE.test(lines[i])&&!RULE.test(lines[i]))p.push(inline(lines[i++]));
    out.push('<p>'+p.join('<br>')+'</p>');
  }
  return {html:out.join('\n'),tasks:task};
}
`;

/** pyre.markdown and the drawing of markdown blocks; needs the runtime's send and run. */
export const ARTIFACT_MARKDOWN_WIRING = String.raw`
function dedent(text){
  var lines=String(text).replace(/\r\n?/g,'\n').split('\n'),min=null;
  lines.forEach(function(l){if(!l.trim())return;var n=/^[ \t]*/.exec(l)[0].length;if(min===null||n<min)min=n});
  return min?lines.map(function(l){return l.slice(Math.min(min,/^[ \t]*/.exec(l)[0].length))}).join('\n'):lines.join('\n');
}
function markdown(target,text,block){
  var el=typeof target==='string'?document.querySelector(target):target;if(!el)throw new Error('pyre.markdown: no element '+target);
  var canEdit=typeof block==='number'&&document.documentElement.hasAttribute('data-pyre-edit');
  el.classList.add('pyre-md');el.innerHTML=pyreMarkdown(dedent(text)).html;
  Array.prototype.forEach.call(el.querySelectorAll('input[data-task]'),function(box){
    if(!canEdit){box.disabled=true;return}
    box.addEventListener('change',function(){send({type:'pyre:task',block:block,index:Number(box.getAttribute('data-task')),checked:box.checked})});
  });
  return el;
}
addEventListener('DOMContentLoaded',function(){
  Array.prototype.forEach.call(document.querySelectorAll('script[type="text/markdown"]'),function(s,b){
    var el=document.createElement('div');s.parentNode.insertBefore(el,s);run(function(){markdown(el,s.textContent,b)});
  });
});
`;
