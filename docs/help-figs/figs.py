# Generador de figuras SVG de la ayuda (es/en). Solo colores con variables CSS.
from xml.sax.saxutils import escape as X
ACC='var(--accent)'
def svg(w,h,label,body):
    return (f'<svg viewBox="0 0 {w} {h}" xmlns="http://www.w3.org/2000/svg" style="font-family:var(--font)" role="img" aria-label="{X(label)}">'
            f'<rect x="0" y="0" width="{w}" height="{h}" rx="12" fill="var(--bg)" stroke="var(--border)" stroke-width="1"/>{body}</svg>')
def R(x,y,w,h,r=8,fill='var(--card)',stroke='var(--border)',dash=None,sw=1):
    d=f' stroke-dasharray="{dash}"' if dash else ''
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>'
def T(x,y,s,size=11,fill='var(--text)',w=400,a='start'):
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}" font-weight="{w}" text-anchor="{a}">{X(s)}</text>'
def tint(p): return f'color-mix(in srgb, var(--accent) {p}%, transparent)'
def chip(x,y,w,label,on=False,h=26):
    if on: return R(x,y,w,h,8,ACC,ACC)+T(x+w/2,y+h/2+4,label,11,'#fff',600,'middle')
    return R(x,y,w,h,8,'var(--card)','var(--border)')+T(x+w/2,y+h/2+4,label,11,'var(--text)',500,'middle')
def badge(cx,cy,n):
    return f'<circle cx="{cx}" cy="{cy}" r="10" fill="{ACC}"/>'+T(cx,cy+4,str(n),11,'#fff',700,'middle')
def dialog(x,y,w,h,title):
    return R(x,y,w,h,12,'var(--card)','var(--border)')+T(x+18,y+28,title,14,'var(--text)',700)+f'<line x1="{x}" y1="{y+42}" x2="{x+w}" y2="{y+42}" stroke="var(--border)"/>'
def footer(x,y,w,h,cancel,go,gow=110):
    by=y+h-42
    return (f'<line x1="{x}" y1="{by-8}" x2="{x+w}" y2="{by-8}" stroke="var(--border)"/>'
            + R(x+w-18-gow-100,by,92,28,8,'none','var(--border)')+T(x+w-18-gow-54,by+18,cancel,11,'var(--text)',500,'middle')
            + R(x+w-18-gow,by,gow,28,8,ACC,ACC)+T(x+w-18-gow/2,by+18,go,11,'#fff',700,'middle'))
def srcline(x,y,name,meta):
    return R(x,y,380,34,8,tint(8),'var(--border)')+T(x+12,y+21,name,11.5,'var(--text)',600)+T(x+368,y+21,meta,10.5,'var(--muted)',400,'end')

L={'es':dict(
 files_menu_cap='Menú ⋮ de un archivo y de una carpeta',
 name='Nombre',mod='Modificado',size='Tamaño',
 conv='Convertir a…',comp='Comprimir…',res='Reducir resolución…',prev='Abrir vista previa',dl='Descargar',ren='Renombrar',dele='Eliminar',
 file_menu='Menú de un archivo',folder_menu='Menú de una carpeta',
 c_title='Comprimir archivo',lvl='Nivel de compresión',low='Suave',bal='Equilibrada',high='Máxima',
 c_hint='Calidad media (≈72 %). PNG: sin pérdida.',keep='Mantiene la resolución original: solo se reduce el peso del archivo.',
 copy='Se crea una copia en la misma carpeta de Drive; el original no se modifica.',cancel='Cancelar',do_comp='Comprimir',
 v_title='Convertir archivo',choose='Elige el formato de destino',gI='Imagen',gV='Vídeo',gA='Audio',gD='Documento',
 v_hint='Solo se convierte la primera página.',do_conv='Convertir',
 r_title='Reducir resolución',orig='Original',new='Nuevo',w='Ancho',h='Alto',locked='Se mantiene la relación de aspecto',
 r_note='Se mantiene la proporción y nunca se amplía.',do_res='Reducir',
 b_title='Comprimir varios archivos',b_cnt='14 archivos (incluidas 2 carpetas)',b_will='Se comprimirán 12 de 14 archivos.',b_zip='3 sin compresión específica se guardan en ZIP.',
 b_dest='Se guardan en una carpeta nueva «comprimidos» dentro de la carpeta actual.',do_b='Comprimir 12 archivos',
 dock='Conversiones en curso',dock_t='Comprimiendo 12 archivos → «comprimidos»',dock_p='Archivo 5 de 12',dock_r='5 listos · 1 omitido',dock_n='foto-04.png: ya está muy optimizado',
 sel='3 seleccionados',sel_clear='Quitar selección',
 steps=['Descargando de Drive','Procesando','Guardando en Drive','Listo: copia creada'],
 g_folder='Carpeta',
),'en':dict(
 files_menu_cap='⋮ menu of a file and of a folder',
 name='Name',mod='Modified',size='Size',
 conv='Convert to…',comp='Compress…',res='Reduce resolution…',prev='Open preview',dl='Download',ren='Rename',dele='Delete',
 file_menu='File menu',folder_menu='Folder menu',
 c_title='Compress file',lvl='Compression level',low='Light',bal='Balanced',high='Maximum',
 c_hint='Medium quality (≈72 %). PNG: lossless.',keep='Keeps the original resolution: only the file weight is reduced.',
 copy='A copy is created in the same Drive folder; the original is not modified.',cancel='Cancel',do_comp='Compress',
 v_title='Convert file',choose='Choose the target format',gI='Image',gV='Video',gA='Audio',gD='Document',
 v_hint='Only the first page is converted.',do_conv='Convert',
 r_title='Reduce resolution',orig='Original',new='New',w='Width',h='Height',locked='Aspect ratio is kept',
 r_note='Aspect ratio is kept and it never upscales.',do_res='Reduce',
 b_title='Compress several files',b_cnt='14 files (including 2 folders)',b_will='12 of 14 files will be compressed.',b_zip='3 with no specific compression are saved in a ZIP.',
 b_dest='They are saved in a new “compressed” folder inside the current folder.',do_b='Compress 12 files',
 dock='Conversions in progress',dock_t='Compressing 12 files → “compressed”',dock_p='File 5 of 12',dock_r='5 done · 1 skipped',dock_n='photo-04.png: already well optimized',
 sel='3 selected',sel_clear='Clear selection',
 steps=['Downloading from Drive','Processing','Saving to Drive','Done: copy created in Drive'],
 g_folder='Folder',
)}
# la etiqueta de formato no cambia entre idiomas

def fig_menu(lg):
    s=L[lg]; b=''
    b+=R(20,16,720,34,8,'var(--card)','var(--border)')+T(40,38,s['name'],11,'var(--muted)',600)+T(430,38,s['mod'],11,'var(--muted)',600)+T(560,38,s['size'],11,'var(--muted)',600)
    b+=R(20,56,720,36,8,tint(14),ACC)+T(40,79,'vacaciones.png' if lg=='es' else 'holiday.png',12,'var(--text)',500)+T(430,79,'08/12/2026',11,'var(--muted)')+T(560,79,'4,2 MB' if lg=='es' else '4.2 MB',11,'var(--muted)')+T(712,80,'⋮',16,'var(--text)',700,'middle')
    b+=R(20,98,720,36,8,'var(--card)','var(--border)')+T(40,121,'Facturas' if lg=='es' else 'Invoices',12,'var(--text)',500)+T(430,121,'01/12/2026',11,'var(--muted)')+T(560,121,'—',11,'var(--muted)')+T(712,122,'⋮',16,'var(--muted)',700,'middle')
    def menu(x,y,items,title):
        h=len(items)*30+16+(10 if any(i=='-' for i in items) else 0)
        o=R(x,y,210,h,10,'var(--card)',ACC)+T(x,y-8,title,10.5,'var(--muted)',600)
        yy=y+10
        for it in items:
            if it=='-': o+=f'<line x1="{x+10}" y1="{yy+4}" x2="{x+200}" y2="{yy+4}" stroke="var(--border)"/>'; yy+=10; continue
            col='#dc2626' if it==s['dele'] else 'var(--text)'
            o+=T(x+16,yy+19,it,11.5,col,500); yy+=30
        return o
    b+=menu(40,170,[s['conv'],s['comp'],s['res'],'-',s['prev'],s['dl'],s['ren'],s['dele']],s['file_menu'])
    b+=menu(300,170,[s['conv'],s['comp'],'-',s['dl'],s['ren'],s['dele']],s['folder_menu'])
    b+=badge(268,190,1)+T(285,194,'',10)
    b+=R(530,170,210,118,10,tint(8),'var(--border)')
    notes=[('Imágenes y vídeos: 3 opciones','Carpetas: procesan su contenido','Clic derecho en carpeta: este menú'),('Images, videos: all 3 options','Folders: also their contents','Right-click a folder: this menu')][lg=='en']
    for i,n in enumerate(notes): b+=T(542,200+i*30,n,10.5,'var(--text)')
    b=b.replace(badge(268,190,1)+T(285,194,'',10),'')
    return svg(760,440,s['files_menu_cap'],b)

def fig_compress(lg):
    s=L[lg]; b=dialog(60,14,640,330,s['c_title'])
    name='vacaciones.png' if lg=='es' else 'holiday.png'
    b+=srcline(80,62,name,'PNG · 4,2 MB' if lg=='es' else 'PNG · 4.2 MB')
    b+=T(80,122,s['lvl'],11.5,'var(--muted)',600)
    b+=chip(80,132,92,s['low'])+chip(180,132,108,s['bal'],True)+chip(296,132,92,s['high'])
    b+=T(80,184,s['c_hint'],11,'var(--muted)')
    b+=R(80,198,540,28,8,'color-mix(in srgb, #059669 10%, transparent)','none')+T(94,216,'✓ '+s['keep'],10.5,'var(--text)')
    b+=R(80,232,540,28,8,tint(8),'none')+T(94,250,'ⓘ '+s['copy'],10.5,'var(--text)')
    b+=footer(60,14,640,330,s['cancel'],s['do_comp'])
    # etiquetas laterales
    b+=badge(44,148,1)+badge(44,184,2)+badge(44,214,3)
    return svg(760,360,s['c_title'],b)

def fig_convert(lg):
    s=L[lg]; b=dialog(60,14,640,340,s['v_title'])
    b+=srcline(80,62,'contrato.docx' if lg=='es' else 'contract.docx','DOCX · 86 KB')
    b+=T(80,116,s['choose'],11.5,'var(--muted)',600)
    rows=[(s['gI'],['PNG','JPG'],'JPG'),(s['gD'],['PDF','TXT','ODT','HTML'],'PDF')]
    y=128
    for g,fm,sel in rows:
        b+=T(80,y+10,g,10.5,'var(--muted)',700); x=80; y+=18
        for f in fm:
            w=60 if len(f)<4 else 72
            b+=chip(x,y,w,f,f==sel and g==s['gD'])+''; x+=w+8
        y+=44
    b+=T(80,y,s['v_hint'] if False else {'es':'El PDF incluye texto, títulos, listas y negritas; no imágenes ni tablas con formato.','en':'The PDF includes text, headings, lists and bold; no images or formatted tables.'}[lg],10.5,'var(--muted)')
    b+=R(80,y+14,540,28,8,tint(8),'none')+T(94,y+32,'ⓘ '+s['copy'],10.5,'var(--text)')
    b+=footer(60,14,640,340,s['cancel'],s['do_conv'])
    b+=badge(44,160,1)+badge(44,y-4,2)
    return svg(760,370,s['v_title'],b)

def fig_resize(lg):
    s=L[lg]; b=dialog(60,14,640,400,s['r_title'])
    b+=srcline(80,62,'panorama.jpg','JPG · 5,8 MB' if lg=='es' else 'JPG · 5.8 MB')
    # vista previa
    b+=R(80,110,250,150,10,'var(--bg)','var(--border)')
    b+=R(98,122,214,120,4,'none','var(--muted)','5 4')   # original
    b+=R(98,122,107,60,4,tint(30),ACC,None,2)             # nuevo 50%
    b+=T(345,128,s['orig'],10.5,'var(--muted)',600)+T(345,146,'3840 × 2160 px',12.5,'var(--text)',700)+f'<rect x="475" y="134" width="40" height="16" rx="8" fill="{tint(16)}"/>'+T(495,146,'16:9',9.5,'var(--text)',600,'middle')
    b+=T(345,176,s['new'],10.5,ACC,600)+T(345,194,'1920 × 1080 px',12.5,ACC,700)+T(345,212,{'es':'−75 % de píxeles','en':'−75 % of pixels'}[lg],10.5,'var(--muted)')
    b+=T(80,284,s['w'],10.5,'var(--muted)',600)+R(80,290,100,26,6,'none','var(--border)')+T(92,308,'1920',12,'var(--text)')
    b+=T(196,308,'🔗',13,'var(--muted)',400,'middle')+R(214,290,100,26,6,'none','var(--border)')+T(226,308,'1080',12,'var(--text)')+T(214,284,s['h'],10.5,'var(--muted)',600)
    b+=T(80,336,s['locked'],10,'var(--muted)')
    for i,v in enumerate(['75 %','50 %','25 %']): b+=chip(480+i*62,290,54,v,i==1,26)
    b+=T(480,284,{'es':'Valores rápidos','en':'Quick values'}[lg],10.5,'var(--muted)',600)
    b+=footer(60,14,640,400,s['cancel'],s['do_res'])
    b+=badge(44,190,1)+badge(44,303,2)
    return svg(760,430,s['r_title'],b)

def fig_batch(lg):
    s=L[lg]; b=dialog(20,14,430,300,s['b_title'])
    b+=T(38,70,s['b_cnt'],11,'var(--text)',600)
    b+=chip(38,86,100,s['low'])+chip(146,86,120,s['bal'],True)+chip(274,86,100,s['high'])
    b+=T(38,142,s['b_will'],10.5,'var(--text)')+T(38,160,s['b_zip'],10.5,'var(--muted)')
    b+=R(38,174,394,50,8,tint(8),'none')+T(50,194,'ⓘ '+s['b_dest'][:s['b_dest'].rfind(' ',0,56)],10,'var(--text)')+T(62,210,s['b_dest'][s['b_dest'].rfind(' ',0,56)+1:],10,'var(--text)')
    b+=R(250,268,182,28,8,ACC,ACC)+T(341,286,s['do_b'],11,'#fff',700,'middle')
    b+=R(144,268,98,28,8,'none','var(--border)')+T(193,286,s['cancel'],11,'var(--text)',500,'middle')
    # dock
    b+=T(480,32,s['dock'],10.5,'var(--muted)',700)
    b+=R(470,42,270,150,12,'var(--card)',ACC)
    b+=T(486,66,s['dock_t'],10.5,'var(--text)',600)+T(486,86,s['dock_p'],10,'var(--muted)')
    b+=R(486,96,238,8,4,tint(16),'none')+R(486,96,100,8,4,ACC,'none')
    b+=T(486,126,s['dock_r'],10.5,'var(--text)',600)+T(486,146,s['dock_n'],9.5,'var(--muted)')
    b+=R(656,162,68,20,6,'none','var(--border)')+T(690,176,s['cancel'],10,'var(--text)',500,'middle')
    # carpeta resultado
    b+=R(470,208,270,34,8,tint(14),ACC)+T(486,230,'📁 '+('comprimidos' if lg=='es' else 'compressed'),11.5,'var(--text)',600)+T(724,230,'⬇ 🗑',10.5,'var(--muted)',400,'end')
    b+=T(470,262,{'es':'La carpeta resultado aparece resaltada','en':'The result folder is highlighted'}[lg],10,'var(--muted)')
    b+=badge(466,56,1)+badge(466,222,2)
    return svg(760,320,s['b_title'],b)

def fig_dock(lg):
    s=L[lg]; b=''
    xs=[40,215,390,565]; 
    for i,(x,lab) in enumerate(zip(xs,s['steps'])):
        last=i==3
        b+=R(x,44,155,64,12,tint(16) if last else 'var(--card)',ACC if last else 'var(--border)')
        b+=f'<circle cx="{x+22}" cy="76" r="10" fill="{ACC}"/>'+T(x+22,80,str(i+1),11,'#fff',700,'middle')
        # texto en 2 líneas
        words=lab.split(' '); mid=(len(words)+1)//2
        l1=' '.join(words[:mid]); l2=' '.join(words[mid:])
        b+=T(x+40,72,l1,10.5,'var(--text)',600)+T(x+40,87,l2,10.5,'var(--text)',600)
        if i<3: b+=f'<path d="M{x+159} 76 h12" stroke="var(--muted)" stroke-width="1.5" fill="none"/><path d="M{x+168} 72 l5 4 l-5 4" stroke="var(--muted)" stroke-width="1.5" fill="none"/>'
    b+=T(380,140,{'es':'Cada tanda dura como mucho unos segundos: la tarjeta sigue sola mientras usas la app.','en':'Each step runs in short batches: the card keeps going on its own while you use the app.'}[lg],10.5,'var(--muted)',400,'middle')
    return svg(760,164,s['dock'],b)

FIGS={'menu':fig_menu,'compress':fig_compress,'convert':fig_convert,'resize':fig_resize,'batch':fig_batch,'dock':fig_dock}
def fig(name,lg,cap):
    return f'<figure class="fig">{FIGS[name](lg)}<figcaption>{X(cap)}</figcaption></figure>'
if __name__=='__main__':
    import sys
    out=sys.argv[1]
    for lg in ('es','en'):
        for n in FIGS:
            open(f'{out}/{n}-{lg}.svg','w').write(FIGS[n](lg).replace('var(--font)','Inter, sans-serif').replace('var(--bg)','#090b10').replace('var(--card)','#12151c').replace('var(--border)','#2a2f3a').replace('var(--text)','#f4f5f7').replace('var(--muted)','#9aa3b2').replace('var(--accent)','#6366f1'))
