import re
H='docs/help/'
def fig(name,cap,lang,narrow=False,attr=False):
    imgs=''.join(f'<img class="t-{t}" src="img/{lang}/{name}-{lang}-{t}.webp" alt="{cap}" loading="lazy" />' for t in ('dark','light'))
    a=f' data-i18n-{lang}' if attr else ''
    return f'<figure class="shot{" narrow" if narrow else ""}"{a}>{imgs}<figcaption>{cap}</figcaption></figure>'
# ---------- Ajustes ----------
ES=f'''
      <p>Los <strong>Ajustes</strong> se abren con el engranaje de la barra superior, con el atajo <strong>Ctrl + S</strong> (configurable) o pulsando tu nombre. El diálogo tiene cuatro pestañas: <strong>Cuenta</strong>, <strong>Panel</strong>, <strong>Atajos teclado</strong> e <strong>IAs</strong> (esta última solo aparece si la pestaña IAs está activada). El botón <strong>Guardar</strong> del pie guarda las pestañas Cuenta, Panel y Atajos; en la pestaña IAs cada cambio se guarda al momento.</p>

      <h2 id="cuenta">Pestaña Cuenta</h2>
      {fig('settings-cuenta','Pestaña Cuenta: perfil de Google y acciones sobre tus datos.','es',True)}
      <ul>
        <li><strong>Perfil:</strong> tu nombre, correo y el estado de la sesión («Sesión activa · Google»).</li>
        <li><strong>Reconectar Google / Drive:</strong> vuelve a pedir el permiso de Google. Úsalo si Archivos deja de cargar o si el acceso a Drive ha caducado.</li>
        <li><strong>Exportar panel (JSON):</strong> descarga <code>launchpad-export.json</code> con secciones, atajos, grupos, fijadas, uso, historial, notas, tareas, cuentas atrás y configuración.</li>
        <li><strong>Importar panel (JSON):</strong> acepta un archivo de hasta 5 MB y <strong>sobrescribe</strong> lo que tengas (te pide confirmación antes).</li>
        <li><strong>Ver tutorial de nuevo:</strong> repite la guía de bienvenida.</li>
        <li><strong>Borrar datos del panel:</strong> pide dos confirmaciones seguidas. No elimina tu cuenta de Google ni tus archivos de Drive.</li>
        <li><strong>Cerrar sesión.</strong></li>
      </ul>
      <p class="note tip"><strong>Consejo:</strong> exporta el panel antes de importar otro o de borrar datos; es tu copia de seguridad.</p>

      <h2 id="panel">Pestaña Panel</h2>
      {fig('settings-panel','Pestaña Panel (desplazada para verla entera): apariencia, comportamiento, panel lateral y pestañas de la barra lateral.','es')}
      <h3>Apariencia y comportamiento</h3>
      <ul>
        <li><strong>Tema:</strong> Oscuro, Claro o Sistema. <strong>Idioma:</strong> Automático, Español o English.</li>
        <li><strong>Sección al abrir:</strong> la que se muestra al entrar, o «Última / primera».</li>
        <li><strong>Reducir animaciones</strong> y <strong>Densidad</strong> (Cómoda o Compacta).</li>
        <li><strong>Ocultar desplegable «Fijadas»</strong>, <strong>Ocultar desplegable «Más usadas»</strong> y <strong>Mostrar recientes</strong>.</li>
        <li><strong>Abrir enlaces en:</strong> nueva pestaña (por defecto) o la misma.</li>
        <li><strong>Buscador:</strong> Google (por defecto), DuckDuckGo, Bing, Brave, Ecosia o Yahoo para el cuadro de búsqueda de Inicio.</li>
        <li id="ia"><strong>Recomendaciones de cambios por IA:</strong> si la activas, cada 7 días la IA revisa tus búsquedas y el uso de atajos y grupos, y propone cambios. Nada se aplica solo: aceptas o rechazas cada sugerencia.</li>
      </ul>
      <h3>Panel lateral de Inicio</h3>
      <ul>
        <li>Interruptor general y uno por widget: <strong>Modos</strong>, <strong>Noticias</strong>, <strong>Notas y tareas</strong> y <strong>Eventos y recordatorios</strong>.</li>
        <li><strong>Tarjetas de Noticias en el panel:</strong> 3, 4 o 5. <strong>Ancho del panel:</strong> Normal o Estrecho.</li>
        <li><strong>Restablecer panel</strong> devuelve solo este panel a sus valores por defecto.</li>
      </ul>
      <h3>Noticias</h3>
      <ul>
        <li><strong>Personalizar noticias con mi actividad</strong> (activada por defecto). El resto de opciones están en el engranaje de Noticias; consulta la <a href="news.html">ayuda de Noticias</a>.</li>
      </ul>
      <h3>Pestañas de la barra lateral</h3>
      <ul>
        <li>Activa o desactiva Noticias, Grupos, Archivos, IAs, Actividad, Calculadora y Organización. Por defecto están activadas Grupos, Archivos, IAs y Organización; Noticias, Actividad y Calculadora, desactivadas. Inicio siempre está visible.</li>
        <li><strong>Restaurar pestañas por defecto</strong> deja ese conjunto.</li>
      </ul>
      <p class="note warn"><strong>Ojo:</strong> <em>Restaurar secciones por defecto</em> (botón rojo al final) pide confirmación y <strong>equivale a borrar los datos del panel</strong>: recarga la app con las secciones y atajos iniciales. Exporta antes si quieres conservar algo.</p>

      <h2 id="atajos">Pestaña Atajos teclado</h2>
      {fig('settings-atajos','Pestaña Atajos teclado: vistas con tecla sola y acciones con Ctrl + tecla.','es',True)}
      <ul>
        <li><strong>Vistas (tecla sola):</strong> Inicio (<kbd>H</kbd>), Grupos (<kbd>G</kbd>), Archivos (<kbd>F</kbd>) y Actividad (<kbd>I</kbd>).</li>
        <li><strong>Acciones (Ctrl + tecla):</strong> Buscar (<kbd>K</kbd>), Ajustes (<kbd>S</kbd>), Edición (<kbd>E</kbd>), Subir (<kbd>U</kbd>), Descargar (<kbd>D</kbd>), Seleccionar todo (<kbd>A</kbd>), Deshacer (<kbd>Z</kbd>) y Refrescar (<kbd>R</kbd>).</li>
        <li>Cada casilla admite <strong>una sola letra de la A a la Z</strong>. Si repites una tecla dentro del mismo grupo, aparece un aviso y no se guarda.</li>
        <li><strong>Guardar atajos</strong> aplica los cambios; <strong>Restaurar por defecto</strong> vuelve a la tabla anterior. Algunas combinaciones las reserva el navegador y pueden no responder.</li>
      </ul>

      <h2 id="ias">Pestaña IAs</h2>
      <p>Aquí están los proveedores, parámetros, personalidades y datos de conversaciones. También se abre con el engranaje de la propia pestaña IAs. Consulta la <a href="ai.html">ayuda de IAs</a>.</p>
'''
EN=f'''
      <p><strong>Settings</strong> open from the gear in the top bar, with the <strong>Ctrl + S</strong> shortcut (configurable), or by clicking your name. The dialog has four tabs: <strong>Account</strong>, <strong>Panel</strong>, <strong>Keyboard shortcuts</strong> and <strong>AI</strong> (the last one only appears when the AI tab is enabled). The <strong>Save</strong> button in the footer saves the Account, Panel and Shortcuts tabs; in the AI tab every change is saved immediately.</p>

      <h2 id="cuenta">Account tab</h2>
      {fig('settings-cuenta','Account tab: Google profile and actions on your data.','en',True)}
      <ul>
        <li><strong>Profile:</strong> your name, e-mail and session status.</li>
        <li><strong>Reconnect Google / Drive:</strong> asks Google for permission again. Use it if Files stops loading or Drive access has expired.</li>
        <li><strong>Export panel (JSON):</strong> downloads <code>launchpad-export.json</code> with sections, shortcuts, groups, pinned, usage, history, notes, tasks, countdowns and settings.</li>
        <li><strong>Import panel (JSON):</strong> accepts a file up to 5 MB and <strong>overwrites</strong> what you have (it asks for confirmation first).</li>
        <li><strong>Replay tutorial:</strong> shows the welcome guide again.</li>
        <li><strong>Delete panel data:</strong> asks for two confirmations in a row. It does not delete your Google account or your Drive files.</li>
        <li><strong>Sign out.</strong></li>
      </ul>
      <p class="note tip"><strong>Tip:</strong> export the panel before importing another one or deleting data; it is your backup.</p>

      <h2 id="panel">Panel tab</h2>
      {fig('settings-panel','Panel tab (scrolled to show it whole): appearance, behavior, side panel and sidebar tabs.','en')}
      <h3>Appearance and behavior</h3>
      <ul>
        <li><strong>Theme:</strong> Dark, Light or System. <strong>Language:</strong> Automatic, Español or English.</li>
        <li><strong>Section on open:</strong> the one shown on login, or “Last / first”.</li>
        <li><strong>Reduce motion</strong> and <strong>Density</strong> (Comfortable or Compact).</li>
        <li><strong>Hide “Pinned” dropdown</strong>, <strong>Hide “Most used” dropdown</strong> and <strong>Show recents</strong>.</li>
        <li><strong>Open links in:</strong> a new tab (default) or the same tab.</li>
        <li><strong>Search engine:</strong> Google (default), DuckDuckGo, Bing, Brave, Ecosia or Yahoo for the Home search box.</li>
        <li id="ia-en"><strong>AI change recommendations:</strong> when on, every 7 days the AI reviews your searches and shortcut/group usage and proposes changes. Nothing is applied automatically: you accept or reject each suggestion.</li>
      </ul>
      <h3>Home side panel</h3>
      <ul>
        <li>A master switch and one per widget: <strong>Modes</strong>, <strong>News</strong>, <strong>Notes and tasks</strong> and <strong>Events and reminders</strong>.</li>
        <li><strong>News cards in the panel:</strong> 3, 4 or 5. <strong>Panel width:</strong> Normal or Narrow.</li>
        <li><strong>Reset panel</strong> restores only this panel to its defaults.</li>
      </ul>
      <h3>News</h3>
      <ul>
        <li><strong>Personalize news with my activity</strong> (on by default). The remaining options are in the News gear; see the <a href="news.html">News help</a>.</li>
      </ul>
      <h3>Sidebar tabs</h3>
      <ul>
        <li>Enable or disable News, Groups, Files, AI, Activity, Calculator and Organization. By default Groups, Files, AI and Organization are on; News, Activity and Calculator are off. Home is always visible.</li>
        <li><strong>Restore default tabs</strong> returns to that set.</li>
      </ul>
      <p class="note warn"><strong>Careful:</strong> <em>Restore default sections</em> (red button at the bottom) asks for confirmation and <strong>is equivalent to deleting panel data</strong>: it reloads the app with the initial sections and shortcuts. Export first if you want to keep anything.</p>

      <h2 id="atajos">Keyboard shortcuts tab</h2>
      {fig('settings-atajos','Keyboard shortcuts tab: single-key views and Ctrl + key actions.','en',True)}
      <ul>
        <li><strong>Views (single key):</strong> Home (<kbd>H</kbd>), Groups (<kbd>G</kbd>), Files (<kbd>F</kbd>) and Activity (<kbd>I</kbd>).</li>
        <li><strong>Actions (Ctrl + key):</strong> Search (<kbd>K</kbd>), Settings (<kbd>S</kbd>), Edit (<kbd>E</kbd>), Upload (<kbd>U</kbd>), Download (<kbd>D</kbd>), Select all (<kbd>A</kbd>), Undo (<kbd>Z</kbd>) and Refresh (<kbd>R</kbd>).</li>
        <li>Each box takes <strong>a single letter from A to Z</strong>. If you repeat a key within the same group, a warning appears and nothing is saved.</li>
        <li><strong>Save shortcuts</strong> applies the changes; <strong>Restore defaults</strong> returns to the table above. Some combinations are reserved by the browser and may not respond.</li>
      </ul>

      <h2 id="ias">AI tab</h2>
      <p>Providers, parameters, personalities and conversation data live here. It also opens from the gear inside the AI tab itself. See the <a href="ai.html">AI help</a>.</p>
'''
s=open(H+'settings.html',encoding='utf-8').read()
a=s.index('<div data-i18n-es>'); b=s.index('<div data-i18n-en>'); c=s.index('</div>\n  </div>\n  <script')
s=s[:a]+'<div data-i18n-es>'+ES+'    </div>\n    '+'<div data-i18n-en>'+EN+'    '+s[c:]
open(H+'settings.html','w',encoding='utf-8').write(s)
# ---------- IAs: captura de la pantalla de conexión + chat rápido ----------
s=open(H+'ai.html',encoding='utf-8').read()
def after_h2(s,pair_es,pair_en,es_html,en_html):
    for h2,html in ((pair_es,es_html),(pair_en,en_html)):
        i=s.index(h2); j=s.index('</h2>',i)+5; s=s[:j]+'\n'+html+s[j:]
    return s
cap_es='Pantalla «Conecta tu primera IA»: elige un proveedor y pega tu API key (captura real).'
cap_en='“Connect your first AI” screen: pick a provider and paste your API key (real capture).'
s=after_h2(s,'<h2 data-i18n-es>1. Proveedores','<h2 data-i18n-en>1. Providers',fig('ai-connect',cap_es,'es',False,True),fig('ai-connect',cap_en,'en',False,True))
tip_es='<p class="note tip" data-i18n-es><strong>Chat rápido:</strong> con la pestaña IAs activada, escribe <kbd>?</kbd> al principio del buscador de Inicio y pulsa Intro para preguntar a la IA sin salir de Inicio.</p>'
tip_en='<p class="note tip" data-i18n-en><strong>Quick chat:</strong> with the AI tab enabled, type <kbd>?</kbd> at the start of the Home search box and press Enter to ask the AI without leaving Home.</p>'
s=after_h2(s,'<h2 data-i18n-es>3. Chats','<h2 data-i18n-en>3. Chats',tip_es,tip_en)
open(H+'ai.html','w',encoding='utf-8').write(s)
# intro EN de Organización
s=open(H+'clock.html',encoding='utf-8').read()
s=s.replace('groups three sub-tabs: <strong>Home</strong> (planner), <strong>Alarms</strong>','groups four sub-tabs: <strong>Home</strong> (planner and time zones), <strong>Alarms</strong>')
open(H+'clock.html','w',encoding='utf-8').write(s)
print('ok')
