from figs import *
def fig_calc(lg):
    es=lg=='es'
    b=''
    b+=R(20,16,430,396,14,'var(--card)','var(--border)')
    b+=R(34,30,150,26,8,tint(10),'var(--border)')+R(36,32,70,22,6,'none','none')
    b+=R(36,32,72,22,6,ACC,ACC)+T(72,47,'Básica' if es else 'Basic',10.5,'#fff',600,'middle')+T(144,47,'Científica' if es else 'Scientific',10.5,'var(--text)',500,'middle')
    b+=R(196,30,92,26,8,tint(10),'var(--border)')+R(198,32,44,22,6,ACC,ACC)+T(220,47,'DEG',10.5,'#fff',600,'middle')+T(266,47,'RAD',10.5,'var(--text)',500,'middle')
    b+=R(400,32,36,22,11,tint(22),'none')+T(418,47,'M',11,'var(--text)',700,'middle')
    b+=R(34,66,402,70,10,'var(--bg)','var(--border)')
    b+=T(48,92,'sin(30) + 2π' if True else '',17,'var(--text)',500)
    b+=T(422,124,'6,7832' if es else '6.7832',22,'var(--text)',700,'end')
    keys=[['2nd','π','e','ANS'],['sin','cos','tan','x!'],['ln','log','xʸ','|x|'],['√','∛','ʸ√x','1/x']]
    for r,row in enumerate(keys):
        for c,k in enumerate(row): b+=chip(34+c*61,148+r*34,56,k,False,28)
    mem=['MC','MR','M+','M−','(',')']
    for c,k in enumerate(mem): b+=chip(34+c*41,288,36,k,False,26)
    nk=[['C','⌫','%','÷'],['7','8','9','×'],['4','5','6','−'],['1','2','3','+']]
    for r,row in enumerate(nk):
        for c,k in enumerate(row): b+=chip(284+c*38,148+r*34,34,k,False,28)
    b+=chip(284,284,72,'±   0',False,28)+chip(360,284,34,'.',False,28)+R(398,284,34,28,8,ACC,ACC)+T(415,303,'=',13,'#fff',700,'middle')
    b+=R(34,324,402,76,10,'none','var(--border)',None,1)
    b+=T(48,344,'Historial' if es else 'History',10.5,'var(--muted)',700)+T(420,344,'🗑',10.5,'var(--muted)',400,'end')
    b+=T(48,364,'sin(30) + 2π',11,'var(--text)')+R(150,352,28,16,8,tint(16),'none')+T(164,364,'DEG',8.5,'var(--text)',600,'middle')+T(420,364,'6,7832' if es else '6.7832',11,'var(--text)',600,'end')
    b+=T(48,386,'200 + 10%',11,'var(--text)')+T(420,386,'220',11,'var(--text)',600,'end')
    # anotaciones
    def note(y,n,t1,t2):
        return badge(480,y,n)+T(498,y-2,t1,11,'var(--text)',600)+T(498,y+14,t2,10.5,'var(--muted)')
    ann=[('Modo y unidad','Básica o Científica; grados o radianes'),('Pantalla','Resultado en vivo mientras escribes'),('2nd','Cambia sin→sin⁻¹, ln→eˣ, √→x²…'),('Memoria','MC MR M+ M−; la «M» avisa si hay valor'),('Teclado numérico','También funciona el teclado físico'),('Historial','Hasta 30; clic para reutilizar')]
    ann_en=[('Mode and unit','Basic or Scientific; degrees or radians'),('Display','Live result while you type'),('2nd','Switches sin→sin⁻¹, ln→eˣ, √→x²…'),('Memory','MC MR M+ M−; “M” shows a stored value'),('Keypad','The physical keyboard works too'),('History','Up to 30; click to reuse')]
    ys=[46,100,166,226,300,364]
    for i,(y,(a,c)) in enumerate(zip(ys,ann_en if lg=='en' else ann)): b+=note(y,i+1,a,c)
    return svg(760,430,'Calculadora científica' if es else 'Scientific calculator',b)
def fig_news(lg):
    es=lg=='es'; b=''
    b+=R(20,16,330,250,12,'var(--card)','var(--border)')
    b+=T(36,42,'Noticias' if es else 'News',13,'var(--text)',700)+T(330,42,'⚙',13,'var(--muted)',400,'end')
    rows=[('Titular de ejemplo sobre tecnología','Medio A · hace 2 h'),('Otro titular de actualidad','Medio B · hace 5 h'),('Tercer titular del día','Medio C · hace 9 h')] if es else [('Sample headline about technology','Outlet A · 2 h ago'),('Another current headline','Outlet B · 5 h ago'),('Third headline of the day','Outlet C · 9 h ago')]
    for i,(h,m) in enumerate(rows):
        y=54+i*62
        b+=R(32,y,306,54,8,'var(--bg)','var(--border)')+T(44,y+22,h,11,'var(--text)',600)+T(44,y+40,m,9.5,'var(--muted)')+T(322,y+24,'⋮',14,'var(--muted)',700,'middle')
    b+=R(190,100,150,92,10,'var(--card)',ACC)
    for i,t in enumerate(['👍 Me gusta','👎 No me gusta','🚫 Bloquear medio'] if es else ['👍 Like','👎 Not interested','🚫 Block outlet']): b+=T(202,124+i*26,t,11,'var(--text)',500)
    b+=R(380,16,360,250,12,'var(--card)',ACC)
    b+=T(396,42,'Configuración de Noticias' if es else 'News settings',13,'var(--text)',700)
    lines=[('Personalizar con mi actividad','Personalize with my activity','on'),('Antigüedad máxima','Maximum age','24 h'),('Temas','Topics','Más · Normal · Menos · Ocultar' if es else 'More · Normal · Less · Hide'),('Idioma y región','Language and region','es · ES'),('Medios bloqueados','Blocked outlets','2')]
    for i,(a,e,v) in enumerate(lines):
        y=66+i*34
        b+=f'<line x1="396" y1="{y+22}" x2="724" y2="{y+22}" stroke="var(--border)"/>'+T(396,y+14,a if es else e,11,'var(--text)',500)
        if v=='on': b+=R(684,y+2,38,18,9,ACC,'none')+f'<circle cx="713" cy="{y+11}" r="7" fill="#fff"/>'
        else: b+=T(724,y+14,v,10.5,'var(--muted)',400,'end')
    b+=badge(30,280,1)+T(48,284,'Menú ⋮ de cada noticia' if es else 'Story ⋮ menu',10.5,'var(--text)',600)
    b+=badge(390,280,2)+T(408,284,'Engranaje: configuración de la barra y de la pestaña' if es else 'Gear: settings for the bar and the tab',10.5,'var(--text)',600)
    return svg(760,300,'Noticias' if es else 'News',b)
FIGS.update({'calc':fig_calc,'news':fig_news})
