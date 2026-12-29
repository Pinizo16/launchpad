# Inserta capturas reales (docs/help/img) en las páginas de ayuda y reescribe Ajustes. Ejecutar desde la raíz del proyecto.
import re, io
H='docs/help/'
def shot(name, cap, lang, narrow=False):
    imgs=''.join(f'<img class="t-{t}" src="img/{lang}/{name}-{lang}-{t}.webp" alt="{cap}" loading="lazy" />' for t in ('dark','light'))
    return f'<figure class="shot{" narrow" if narrow else ""}">{imgs}<figcaption>{cap}</figcaption></figure>'
def rw(f,fn):
    s=open(H+f,encoding='utf-8').read(); n=fn(s); open(H+f,'w',encoding='utf-8').write(n)
FIG=re.compile(r'<figure class="fig">.*?</figure>',re.S)
def replace_nth(s, idxs, make):
    ms=list(FIG.finditer(s)); out=s
    for k in sorted(idxs, reverse=True):
        m=ms[k]; out=out[:m.start()]+make(k)+out[m.end():]
    return out
CAP={
 'home':('Inicio en escritorio, capturado de la propia app: navegación a la izquierda, buscador y secciones en el centro, panel lateral a la derecha.','Home on desktop, captured from the app itself: navigation on the left, search and sections in the middle, side panel on the right.'),
 'calc':('Calculadora en modo Científica (captura real): el número grande es el resultado en vivo; a la derecha, el historial y los botones de memoria («Memoria: 0,5» confirma el valor guardado).','Calculator in Scientific mode (real capture): the large number is the live result; on the right, the history and memory buttons (“Memory: 0.5” confirms the stored value).'),
 'groups':('Vista Grupos de la app con dos grupos de ejemplo.','Groups view of the app with two sample groups.'),
 'org-planner':('Subpestaña Inicio: reloj, zonas horarias, aviso por correo y calendario del mes con el detalle del día.','Home sub-tab: clock, time zones, e-mail alerts and the month calendar with the day detail.'),
 'org-alarms':('Subpestaña Alarmas.','Alarms sub-tab.'),
 'org-pomodoro':('Subpestaña Pomodoro: ciclo de enfoque con temporizador y ajustes plegables.','Pomodoro sub-tab: a focus cycle with timer and collapsible settings.'),
}
def S(n,lang): return shot(n,CAP[n][0 if lang=='es' else 1],lang)
def langof(txt): return 'es' if 'data-i18n-es' in txt[:0] else None
def blocks(s):
    """devuelve (inicio,fin,lang) de cada bloque <div data-i18n-es|en> de primer nivel"""
    out=[]
    for m in re.finditer(r'<div data-i18n-(es|en)>',s):
        out.append((m.start(),m.group(1)))
    return out
def per_lang(s, fn):
    """aplica fn(trozo, lang) a cada bloque de idioma (de abajo arriba para no mover índices)"""
    b=blocks(s)
    for i in range(len(b)-1,-1,-1):
        a,l=b[i]; e=b[i+1][0] if i+1<len(b) else len(s)
        s=s[:a]+fn(s[a:e],l)+s[e:]
    return s
def home(s):
    def f(t,l):
        return FIG.sub(lambda m: S('home',l) if ('Disposición de Inicio' in m.group(0) or 'Home layout on desktop' in m.group(0)) else m.group(0), t)
    return per_lang(s,f)
rw('home.html',home)
def calc(s): return per_lang(s,lambda t,l: FIG.sub(lambda m:S('calc',l),t,count=1))
rw('calculator.html',calc)
def groups(s): return per_lang(s,lambda t,l: (lambda m: t[:m.start()]+S('groups',l)+t[m.start():])(FIG.search(t)))
rw('groups.html',groups)
def clock(s):
    s=s.replace('reúne tres subpestañas: <strong>Inicio</strong> (planificador), <strong>Alarmas</strong> y <strong>Temporizador</strong> (cronómetro y cuenta atrás)','reúne cuatro subpestañas: <strong>Inicio</strong> (planificador y zonas horarias), <strong>Alarmas</strong>, <strong>Temporizador</strong> (cronómetro y cuenta atrás) y <strong>Pomodoro</strong>')
    def f(t,l):
        pa=re.search(r'<p><strong>(Organización|Organization)</strong>.*?</p>',t,re.S)
        if pa: t=t[:pa.end()]+'\n'+S('org-planner',l)+t[pa.end():]
        for hid,n in (('alarms','org-alarms'),('pomodoro','org-pomodoro')):
            m=re.search(r'<h2 id="%s">.*?</h2>'%hid,t)
            if m: t=t[:m.end()]+'\n'+S(n,l)+t[m.end():]
        return t
    return per_lang(s,f)
rw('clock.html',clock)
print('ok')
