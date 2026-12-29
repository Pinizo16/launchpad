// Para la futura pestaña de gestión (aún sin cargar). Uso: LPStorageCard(archivos, contenedor). Estilos .st en css/core/motion.css
(()=>{
const KINDS=[['Fotos',/\.(png|jpe?g|gif|webp|svg|heic)$/i,'#3ec9ff'],['Vídeos',/\.(mp4|webm|mov|mkv|avi)$/i,'#c69bff'],['Documentos',/\.(pdf|docx?|xlsx?|pptx?|txt|md)$/i,'#ffd23f'],['Otros',/./,'#ccc']];
const size=b=>{const i=b?Math.min(3,Math.log(b)/Math.log(1024)|0):0;return (b/1024**i).toFixed(i?1:0)+' '+['B','KB','MB','GB'][i]};
window.LPStorageCard=(list,host)=>{const sum=[0,0,0,0];
  (list||[]).forEach(f=>{if(f.type!=='folder')sum[KINDS.findIndex(k=>(k[1] as any).test(f.name||'')||k[0]==='Otros')]+=+f.size||0});
  const tot=sum.reduce((a,b)=>a+b,0);
  let card=host.querySelector(':scope>.st');
  if(!card){card=host.appendChild(Object.assign(document.createElement('section'),{className:'st'}))}
  card.hidden=!tot;
  card.innerHTML=`<small>En esta carpeta</small><b>${size(tot)}</b><div class="st-bar">${KINDS.map((k,i)=>`<i style="--c:${k[2]};flex-grow:${sum[i]};${sum[i]?'':'display:none'}"></i>`).join('')}</div>`+
    KINDS.map((k,i)=>`<div class="st-row" style="--c:${k[2]}">${k[0]}<span>${size(sum[i])}</span></div>`).join('');};
})();
