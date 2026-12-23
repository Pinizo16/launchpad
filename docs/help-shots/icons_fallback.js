(()=>{
const P={
 home:'<path d="M3 11l9-8 9 8v10h-6v-6H9v6H3z"/>',folder:'<path d="M3 6h7l2 2h9v11H3z"/>',
 smart_toy:'<rect x="4" y="8" width="16" height="11" rx="2"/><circle cx="9" cy="13" r="1.3"/><circle cx="15" cy="13" r="1.3"/><path d="M12 8V4"/>',
 insights:'<path d="M4 19V5M4 19h16M8 15l4-4 3 3 5-6"/>',calculate:'<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M9 12h1M14 12h1M9 16h1M14 16h1"/>',
 schedule:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',newspaper:'<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 9h8M8 13h8M8 16h5"/>',
 tab_group:'<rect x="3" y="7" width="18" height="12" rx="2"/><path d="M3 7l3-3h5l2 3"/>',menu_open:'<path d="M4 6h16M4 12h10M4 18h16"/>',
 settings:'<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
 edit:'<path d="M4 20l4-1 11-11-3-3L5 16z"/>',search:'<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>',
 account_circle:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="10" r="3"/><path d="M6 18c2-3 10-3 12 0"/>',
 help:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 015 .5c0 2-2.5 2-2.5 4M12 17v.5"/>',
 close:'<path d="M6 6l12 12M18 6L6 18"/>',add:'<path d="M12 5v14M5 12h14"/>',more_vert:'<circle cx="12" cy="5" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="12" cy="19" r="1.2"/>',
 push_pin:'<path d="M9 3h6l-1 6 3 3H7l3-3zM12 12v9"/>',expand_more:'<path d="M6 9l6 6 6-6"/>',expand_less:'<path d="M6 15l6-6 6 6"/>',
 chevron_right:'<path d="M9 6l6 6-6 6"/>',chevron_left:'<path d="M15 6l-6 6 6 6"/>',upload:'<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>',download:'<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>',
 undo:'<path d="M9 7L4 12l5 5M4 12h11a5 5 0 010 10"/>',refresh:'<path d="M20 11a8 8 0 10-2 6M20 4v7h-7"/>',delete:'<path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/>',
 logout:'<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',dark_mode:'<path d="M20 14A8 8 0 1110 4a6 6 0 0010 10z"/>',light_mode:'<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
 notifications:'<path d="M6 17V11a6 6 0 0112 0v6l2 2H4zM10 21h4"/>',star:'<path d="M12 3l2.7 5.6 6.3.9-4.5 4.4 1 6.1L12 17l-5.5 3 1-6.1L3 9.5l6.3-.9z"/>',
 send:'<path d="M3 11l18-8-8 18-2-8z"/>',mic:'<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
 backspace:'<path d="M9 5h11v14H9L3 12z"/><path d="M12 9l5 6M17 9l-5 6"/>',
};
function paint(el){
  if(el.dataset.lpi) return; const n=(el.textContent||'').trim(); if(!n||n.length>30) return;
  const body=P[n]; el.dataset.lpi=n;
  const sz=parseFloat(getComputedStyle(el).fontSize)||20;
  el.style.cssText+=';font-size:0!important;display:inline-flex;align-items:center;justify-content:center;width:'+sz+'px;height:'+sz+'px;overflow:visible';
  el.innerHTML='<svg viewBox="0 0 24 24" width="'+sz+'" height="'+sz+'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+(body||'<circle cx="12" cy="12" r="3"/>')+'</svg>';
}
function sweep(){document.querySelectorAll('.material-symbols-outlined').forEach(paint)}
document.addEventListener('DOMContentLoaded',()=>{try{new MutationObserver(sweep).observe(document.documentElement,{childList:true,subtree:true});}catch(e){} sweep();});
setInterval(sweep,150);
})();
