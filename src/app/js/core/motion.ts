(()=>{
const $=(s,r=document)=>r.querySelector(s), lang=()=>document.documentElement.lang||'es';
const el=(t,c,h='')=>Object.assign(document.createElement(t),{className:c,innerHTML:h});
const sb=$('#sidebar'), nav=$('.sidebar-nav'), ink=el('i','nav-ink'); nav.prepend(ink);
let last=0;
const move=()=>{const a=$('.nav-item.active:not([hidden])',nav);ink.hidden=!a;if(!a)return;
  ink.classList.toggle('down',a.offsetTop>last);last=a.offsetTop;
  ink.style.top=a.offsetTop+'px';ink.style.bottom=(nav.offsetHeight-a.offsetTop-a.offsetHeight)+'px';};
new MutationObserver(move).observe(nav,{subtree:true,attributeFilter:['class','hidden']});
new ResizeObserver(move).observe(nav);
try{if(localStorage.lpRail==='1'&&innerWidth>900)sb.classList.add('collapsed')}catch(_){}

let chip;const end=()=>{chip?.remove();chip=null};
addEventListener('dragover',e=>{if(!e.dataTransfer.types.includes('Files')||!$('#view-files.active'))return;
  if(!chip){const n=e.dataTransfer.items.length;chip=document.body.appendChild(el('div','drag-chip',n+(n===1?' archivo':' archivos')))}
  chip.style.translate=`${e.clientX+14}px ${e.clientY+10}px`;chip.style.rotate=Math.max(-8,Math.min(8,e.movementX))+'deg';});
addEventListener('drop',end,true);addEventListener('dragleave',e=>{if(!e.relatedTarget)end()});addEventListener('dragend',end);

function calendar(from,to){
  const c=el('div','cal'), iso=d=>d.toLocaleDateString('sv'); let m=new Date();m.setDate(1);
  const draw=()=>{const a=from.value,b=to.value,y=m.getFullYear(),mo=m.getMonth();
    let h=`<header><button type="button" data-m="-1">‹</button><strong>${m.toLocaleDateString(lang(),{month:'long',year:'numeric'})}</strong><button type="button" data-m="1">›</button></header><div class="cal-g">`+'LMXJVSD'.split('').map(x=>`<small>${x}</small>`).join('')+'<i></i>'.repeat((m.getDay()+6)%7);
    for(let d=1;d<=new Date(y,mo+1,0).getDate();d++){const s=iso(new Date(y,mo,d));h+=`<button type="button" data-d="${s}" class="${s===a||s===b?'end':a&&b&&s>a&&s<b?'in':''}">${d}</button>`}
    c.innerHTML=h+'</div><small>'+(a?a+(b?` – ${b} · ${Math.round(((new Date(b) as any)-(new Date(a) as any))/864e5)+1} días`:' · ¿hasta?'):'Elige el inicio')+'</small>';};
  c.onclick=e=>{e.stopPropagation();const t=e.target.dataset;
    if(t.m)m.setMonth(m.getMonth()+ +t.m);
    else if(t.d){if(!from.value||to.value||t.d<from.value){from.value=t.d;to.value=''}else to.value=t.d;
      [from,to].forEach(i=>i.dispatchEvent(new Event('change',{bubbles:true})))}
    else return;draw()};
  from.form.addEventListener('reset',()=>setTimeout(draw));
  from.form.addEventListener('focusin',draw);draw();return c;}
new MutationObserver(()=>{const f=$('#fxFrom'),t=$('#fxTo');if(!f||f.dataset.cal)return;f.dataset.cal=1;
  f.closest('.fx-row').after(calendar(f,t));[f,t].forEach(i=>{i.type='hidden';i.parentElement.hidden=true})}).observe(document.body,{childList:true,subtree:true});
})();
(()=>{let q=0;const last={};
const set=(c,v)=>['--x','--y','--w','--h'].forEach((n,i)=>c.style.setProperty(n,v[i]));
const paint=()=>{q=0;document.querySelectorAll('.search-modes,.category-tabs,.pl-seg,.news-seg,.settings-tabs').forEach(c=>{
  const a=c.querySelector(':scope>.active,:scope>[aria-pressed=true]');
  const v=a?[a.offsetLeft+'px',a.offsetTop+'px',a.offsetWidth+'px',a.offsetHeight+'px']:['0','0','0','0'];
  const k=c.classList[0];
  if(!c.style.getPropertyValue('--w')&&last[k]){set(c,last[k]);void getComputedStyle(c,'::before').width;}
  set(c,v);if(a&&a.offsetWidth)last[k]=v;});};
const ask=()=>{q=q||requestAnimationFrame(paint)};
new MutationObserver(ask).observe(document.body,{subtree:true,childList:true,attributeFilter:['class','aria-pressed','hidden']});
addEventListener('resize',ask);document.fonts.ready.then(ask);ask();})();

// al cambiar de carpeta, la tabla entra desde la derecha
(()=>{const bc=document.getElementById('filesBreadcrumb');let prev='';
new MutationObserver(()=>{const now=bc.textContent;if(now===prev)return;const d=now.length>=prev.length?1:-1;prev=now;
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)document.getElementById('filesTable').animate([{opacity:0,transform:`translateX(${24*d}px)`},{opacity:1,transform:'none'}],{duration:320,easing:'cubic-bezier(.22,1,.36,1)'});
}).observe(bc,{childList:true,subtree:true,characterData:true});})();
