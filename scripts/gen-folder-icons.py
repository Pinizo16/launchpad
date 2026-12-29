#!/usr/bin/env python3
"""Genera src/app/js/files/folder-icons.ts (después: bun run build) y app/i18n/{es,en}/foldericons.json a partir de CATALOGO.
Valida cada nombre contra la lista oficial de glifos de Material Symbols (--codepoints fichero) y contra el saneador del
backend (backend/src/clean.rs): [a-z0-9_], máx. 32 para dejar sitio a «__rrggbb» dentro de los 40 permitidos.
Uso: python3 scripts/gen-folder-icons.py [--codepoints /ruta/MaterialSymbolsOutlined.codepoints]"""
import json, re, sys, os

CATALOGO = [
 ('general', 'General', 'General', 'inicio básico común', 'basic common', [
  ('folder','Carpeta','Folder'),('folder_open','Carpeta abierta','Open folder'),('folder_special','Carpeta especial','Special folder'),
  ('folder_shared','Carpeta compartida','Shared folder'),('create_new_folder','Carpeta nueva','New folder'),('topic','Tema','Topic'),
  ('drive_file_move','Mover archivo','Moved file'),('inventory_2','Caja','Box'),('archive','Archivo','Archive'),('bookmark','Marcador','Bookmark'),
  ('star','Estrella','Star'),('favorite','Favorito','Favorite'),('label','Etiqueta','Label'),('push_pin','Fijado','Pinned'),('flag','Bandera','Flag'),
  ('cloud','Nube','Cloud'),('bolt','Rayo','Bolt'),('category','Categoría','Category'),('apps','Aplicaciones','Apps'),('home_storage','Almacén','Storage')]),
 ('work', 'Trabajo', 'Work', 'empleo oficina empresa negocio', 'job office company business', [
  ('work','Trabajo','Work'),('business_center','Maletín','Briefcase'),('apartment','Oficina','Office'),('corporate_fare','Empresa','Company'),
  ('badge','Credencial','Badge'),('groups','Equipo','Team'),('handshake','Acuerdo','Deal'),('assignment','Tarea','Assignment'),
  ('task_alt','Tareas hechas','Done tasks'),('event_note','Agenda','Agenda'),('calendar_month','Calendario','Calendar'),('schedule','Horario','Schedule'),
  ('mail','Correo','Mail'),('contacts','Contactos','Contacts'),('print','Impresión','Printing'),('request_quote','Presupuesto','Quote'),
  ('analytics','Análisis','Analytics'),('trending_up','Crecimiento','Growth'),('campaign','Campaña','Campaign'),('support_agent','Soporte','Support')]),
 ('study', 'Estudio', 'Study', 'universidad colegio apuntes clase examen', 'university school notes class exam', [
  ('school','Escuela','School'),('menu_book','Libro','Book'),('auto_stories','Lecturas','Reading'),('local_library','Biblioteca','Library'),
  ('history_edu','Historia','History'),('edit_note','Apuntes','Notes'),('quiz','Examen','Quiz'),('psychology','Psicología','Psychology'),
  ('calculate','Cálculo','Calculation'),('functions','Funciones','Functions'),('translate','Idiomas','Languages'),('draw','Dibujo','Drawing'),
  ('science','Ciencias','Science'),('biotech','Biotecnología','Biotech'),('architecture','Arquitectura','Architecture'),('workspace_premium','Título','Degree'),
  ('lightbulb','Ideas','Ideas'),('format_quote','Citas','Quotes'),('book','Cuaderno','Notebook'),('collections_bookmark','Colección','Collection')]),
 ('projects', 'Proyectos', 'Projects', 'plan objetivo kanban', 'plan goal kanban', [
  ('rocket_launch','Lanzamiento','Launch'),('flag','Hito','Milestone'),('target','Objetivo','Target'),('view_kanban','Tablero','Board'),
  ('account_tree','Estructura','Structure'),('timeline','Cronología','Timeline'),('checklist','Lista','Checklist'),('lightbulb','Idea','Idea'),
  ('construction','En obra','Under construction'),('engineering','Ingeniería','Engineering'),('handyman','Bricolaje','DIY'),('dashboard','Panel','Dashboard'),
  ('route','Hoja de ruta','Roadmap'),('hub','Hub','Hub'),('extension','Extensión','Extension'),('deployed_code','Producto','Product'),
  ('layers','Capas','Layers'),('widgets','Componentes','Components'),('emoji_objects','Inspiración','Inspiration'),('stacks','Pila','Stack')]),
 ('docs', 'Documentos', 'Documents', 'papeles contratos facturas pdf', 'papers contracts invoices pdf', [
  ('description','Documento','Document'),('article','Artículo','Article'),('picture_as_pdf','PDF','PDF'),('contract','Contrato','Contract'),
  ('receipt_long','Facturas','Invoices'),('receipt','Recibo','Receipt'),('assignment','Informe','Report'),('draft','Borrador','Draft'),
  ('note_stack','Notas','Notes'),('sticky_note_2','Nota','Sticky note'),('attach_file','Adjuntos','Attachments'),('content_paste','Plantillas','Templates'),
  ('gavel','Legal','Legal'),('policy','Política','Policy'),('summarize','Resúmenes','Summaries'),('scanner','Escaneos','Scans'),
  ('fact_check','Verificado','Checked'),('table_chart','Tablas','Tables'),('slideshow','Presentaciones','Presentations'),('menu_book','Manuales','Manuals')]),
 ('photos', 'Fotos', 'Photos', 'imágenes fotografía cámara álbum', 'images photography camera album', [
  ('photo_library','Fototeca','Photo library'),('photo_camera','Cámara','Camera'),('image','Imagen','Image'),('collections','Colección','Collection'),
  ('photo_album','Álbum','Album'),('landscape','Paisaje','Landscape'),('portrait','Retrato','Portrait'),('camera_roll','Carrete','Camera roll'),
  ('filter_vintage','Flores','Flowers'),('wallpaper','Fondos','Wallpapers'),('panorama','Panorámica','Panorama'),('burst_mode','Ráfaga','Burst'),
  ('screenshot_monitor','Capturas','Screenshots'),('face','Caras','Faces'),('hdr_strong','HDR','HDR'),('add_a_photo','Fotos nuevas','New photos'),
  ('imagesearch_roller','Retoque','Editing'),('camera','Objetivo','Lens'),('brush','Pincel','Brush'),('photo_size_select_large','Recortes','Crops')]),
 ('music', 'Música', 'Music', 'canciones audio podcast sonido', 'songs audio podcast sound', [
  ('music_note','Música','Music'),('library_music','Biblioteca musical','Music library'),('queue_music','Listas','Playlists'),('album','Álbum','Album'),
  ('audiotrack','Pista','Track'),('headphones','Auriculares','Headphones'),('piano','Piano','Piano'),('mic','Micrófono','Microphone'),
  ('podcasts','Podcasts','Podcasts'),('graphic_eq','Ecualizador','Equalizer'),('radio','Radio','Radio'),('speaker','Altavoz','Speaker'),
  ('volume_up','Volumen','Volume'),('lyrics','Letras','Lyrics'),('music_video','Videoclips','Music videos'),('artist','Artistas','Artists'),
  ('equalizer','Mezcla','Mix'),('voice_chat','Voz','Voice'),('stadium','Conciertos','Concerts'),('theater_comedy','Teatro','Theater')]),
 ('video', 'Vídeo y cine', 'Video & film', 'películas series grabaciones', 'movies series recordings', [
  ('movie','Películas','Movies'),('videocam','Cámara de vídeo','Video camera'),('video_library','Videoteca','Video library'),('theaters','Cine','Cinema'),
  ('live_tv','Televisión','TV'),('smart_display','Reproductor','Player'),('slow_motion_video','Cámara lenta','Slow motion'),('animation','Animación','Animation'),
  ('subtitles','Subtítulos','Subtitles'),('videogame_asset','Capturas de juego','Game clips'),('screen_record','Grabaciones','Recordings'),('movie_edit','Montaje','Editing'),
  ('tv','Series','Shows'),('local_movies','Clips','Clips'),('cast','Emisión','Casting'),('mms','Mensajes de vídeo','Video messages'),
  ('hd','Alta definición','High definition'),('timer','Duración','Duration'),('play_circle','Reproducir','Play'),('airplay','Pantalla','Screen')]),
 ('finance', 'Finanzas', 'Finance', 'dinero banco impuestos gastos ahorro', 'money bank taxes expenses savings', [
  ('payments','Pagos','Payments'),('account_balance','Banco','Bank'),('account_balance_wallet','Cartera','Wallet'),('savings','Ahorros','Savings'),
  ('credit_card','Tarjetas','Cards'),('receipt_long','Gastos','Expenses'),('request_quote','Presupuestos','Quotes'),('currency_exchange','Divisas','Currency'),
  ('euro','Euro','Euro'),('attach_money','Dólar','Dollar'),('trending_up','Inversiones','Investments'),('pie_chart','Reparto','Breakdown'),
  ('query_stats','Estadísticas','Statistics'),('real_estate_agent','Inmobiliaria','Real estate'),('calculate','Cuentas','Accounts'),('paid','Ingresos','Income'),
  ('price_check','Precios','Prices'),('monetization_on','Monedas','Coins'),('percent','Intereses','Interest'),('contract','Hacienda','Taxes')]),
 ('travel', 'Viajes', 'Travel', 'vacaciones vuelos hoteles mapas', 'holidays flights hotels maps', [
  ('flight','Vuelos','Flights'),('luggage','Equipaje','Luggage'),('hotel','Hoteles','Hotels'),('beach_access','Playa','Beach'),
  ('map','Mapas','Maps'),('explore','Explorar','Explore'),('travel_explore','Planes','Plans'),('directions_car','Coche','Car'),
  ('train','Tren','Train'),('directions_bus','Autobús','Bus'),('directions_boat','Barco','Boat'),('two_wheeler','Moto','Motorbike'),
  ('pedal_bike','Bicicleta','Bike'),('hiking','Senderismo','Hiking'),('camping','Camping','Camping'),('public','Mundo','World'),
  ('location_on','Lugares','Places'),('terrain','Montaña','Mountains'),('sailing','Velero','Sailing'),('local_airport','Aeropuerto','Airport')]),
 ('code', 'Código y tecnología', 'Code & tech', 'programación desarrollo software web servidor', 'programming development software web server', [
  ('code','Código','Code'),('terminal','Terminal','Terminal'),('data_object','Datos','Data'),('database','Base de datos','Database'),
  ('dns','Servidores','Servers'),('cloud_sync','Sincronización','Sync'),('api','API','API'),('bug_report','Errores','Bugs'),
  ('integration_instructions','Integraciones','Integrations'),('webhook','Webhooks','Webhooks'),('developer_mode','Desarrollo','Development'),('memory','Hardware','Hardware'),
  ('devices','Dispositivos','Devices'),('computer','Ordenador','Computer'),('smartphone','Móvil','Phone'),('router','Red','Network'),
  ('storage','Almacenamiento','Storage'),('security','Seguridad','Security'),('commit','Git','Git'),('web','Web','Web')]),
 ('games', 'Juegos', 'Games', 'videojuegos ocio mesa consola', 'video games leisure board console', [
  ('sports_esports','Videojuegos','Video games'),('videogame_asset','Consola','Console'),('casino','Dados','Dice'),('extension','Puzles','Puzzles'),
  ('toys','Juguetes','Toys'),('smart_toy','Robots','Robots'),('joystick','Mando','Joystick'),('swords','Combate','Combat'),
  ('chess','Ajedrez','Chess'),('trophy','Trofeos','Trophies'),('military_tech','Logros','Achievements'),('rocket','Aventura','Adventure'),
  ('stadia_controller','Mandos','Controllers'),('psychology_alt','Estrategia','Strategy'),('mood','Diversión','Fun'),('celebration','Fiesta','Party'),
  ('castle','Fantasía','Fantasy'),('sports_score','Marcador','Score'),('nest_remote','Mando a distancia','Remote'),('movie_filter','Mods','Mods')]),
 ('health', 'Salud y deporte', 'Health & sport', 'médico ejercicio gimnasio entrenamiento dieta', 'medical exercise gym training diet', [
  ('favorite','Corazón','Heart'),('health_and_safety','Salud','Health'),('medical_services','Médico','Medical'),('medication','Medicación','Medication'),
  ('vaccines','Vacunas','Vaccines'),('monitor_heart','Constantes','Vitals'),('fitness_center','Gimnasio','Gym'),('directions_run','Correr','Running'),
  ('self_improvement','Bienestar','Wellbeing'),('spa','Relax','Relax'),('sports_soccer','Fútbol','Football'),('sports_basketball','Baloncesto','Basketball'),
  ('sports_tennis','Tenis','Tennis'),('pool','Natación','Swimming'),('sports_martial_arts','Artes marciales','Martial arts'),('nutrition','Nutrición','Nutrition'),
  ('bedtime','Sueño','Sleep'),('psychiatry','Mente','Mind'),('stethoscope','Consulta','Doctor visit'),('emergency','Urgencias','Emergency')]),
 ('home', 'Hogar y familia', 'Home & family', 'casa familia niños mascotas hijos', 'house family kids pets children', [
  ('home','Casa','Home'),('family_restroom','Familia','Family'),('child_care','Niños','Kids'),('pets','Mascotas','Pets'),
  ('cottage','Cabaña','Cottage'),('chair','Muebles','Furniture'),('bed','Dormitorio','Bedroom'),('kitchen','Cocina','Kitchen'),
  ('bathtub','Baño','Bathroom'),('yard','Jardín','Garden'),('garage','Garaje','Garage'),('cleaning_services','Limpieza','Cleaning'),
  ('roofing','Reformas','Renovation'),('key','Llaves','Keys'),('lightbulb','Luz','Lighting'),('electrical_services','Instalaciones','Utilities'),
  ('cake','Cumpleaños','Birthdays'),('volunteer_activism','Regalos','Gifts'),('elderly','Mayores','Elders'),('house','Vivienda','Housing')]),
 ('food', 'Comida', 'Food', 'cocina recetas restaurantes bebidas', 'cooking recipes restaurants drinks', [
  ('restaurant','Restaurantes','Restaurants'),('restaurant_menu','Menú','Menu'),('lunch_dining','Comidas','Meals'),('local_pizza','Pizza','Pizza'),
  ('bakery_dining','Panadería','Bakery'),('cake','Tartas','Cakes'),('ramen_dining','Ramen','Ramen'),('coffee','Café','Coffee'),
  ('local_bar','Cócteles','Cocktails'),('wine_bar','Vinos','Wine'),('sports_bar','Cervezas','Beer'),('egg','Huevos','Eggs'),
  ('nutrition','Fruta','Fruit'),('icecream','Helados','Ice cream'),('set_meal','Pescado','Fish'),('kitchen','Recetas','Recipes'),
  ('outdoor_grill','Barbacoa','Barbecue'),('soup_kitchen','Sopas','Soups'),('tapas','Tapas','Tapas'),('shopping_basket','Compra','Groceries')]),
 ('nature', 'Naturaleza y animales', 'Nature & animals', 'plantas animales clima campo', 'plants animals weather countryside', [
  ('park','Parque','Park'),('forest','Bosque','Forest'),('eco','Ecología','Eco'),('grass','Césped','Grass'),
  ('local_florist','Flores','Flowers'),('water_drop','Agua','Water'),('waves','Mar','Sea'),('sunny','Sol','Sun'),
  ('nights_stay','Noche','Night'),('cloud','Nubes','Clouds'),('thunderstorm','Tormenta','Storm'),('ac_unit','Nieve','Snow'),
  ('landscape','Montañas','Mountains'),('pets','Perros','Dogs'),('emoji_nature','Insectos','Bugs'),('cruelty_free','Conejo','Rabbit'),
  ('sailing','Mar abierto','Open sea'),('compost','Compost','Compost'),('recycling','Reciclaje','Recycling'),('agriculture','Campo','Farm')]),
 ('shopping', 'Compras', 'Shopping', 'tienda pedidos ropa regalos', 'shop orders clothes gifts', [
  ('shopping_cart','Carrito','Cart'),('shopping_bag','Bolsa','Bag'),('storefront','Tienda','Store'),('local_mall','Centro comercial','Mall'),
  ('sell','En venta','For sale'),('loyalty','Fidelidad','Loyalty'),('redeem','Cupones','Coupons'),('local_offer','Ofertas','Offers'),
  ('checkroom','Ropa','Clothes'),('watch','Relojes','Watches'),('diamond','Joyas','Jewelry'),('local_shipping','Envíos','Shipping'),
  ('inventory','Inventario','Inventory'),('package_2','Paquetes','Packages'),('volunteer_activism','Regalos','Gifts'),('list_alt','Lista de deseos','Wishlist'),
  ('receipt','Tickets','Tickets'),('price_change','Precios','Prices'),('barcode','Códigos','Barcodes'),('devices','Electrónica','Electronics')]),
 ('people', 'Personas y social', 'People & social', 'amigos contactos redes chat comunidad', 'friends contacts networks chat community', [
  ('person','Persona','Person'),('group','Grupo','Group'),('groups','Comunidad','Community'),('diversity_3','Amigos','Friends'),
  ('contacts','Contactos','Contacts'),('chat','Chat','Chat'),('forum','Foros','Forums'),('mail','Correo','Mail'),
  ('share','Compartido','Shared'),('public','Redes','Networks'),('thumb_up','Me gusta','Likes'),('emoji_events','Eventos','Events'),
  ('celebration','Celebraciones','Celebrations'),('cake','Cumpleaños','Birthdays'),('favorite','Pareja','Partner'),('record_voice_over','Charlas','Talks'),
  ('supervisor_account','Equipo','Team'),('person_search','Candidatos','Candidates'),('mood','Emociones','Moods'),('call','Llamadas','Calls')]),
 ('tools', 'Herramientas', 'Tools', 'utilidades ajustes bricolaje reparar', 'utilities settings diy repair', [
  ('build','Herramientas','Tools'),('handyman','Reparaciones','Repairs'),('settings','Ajustes','Settings'),('tune','Preferencias','Preferences'),
  ('construction','Obras','Works'),('hardware','Ferretería','Hardware'),('plumbing','Fontanería','Plumbing'),('carpenter','Carpintería','Carpentry'),
  ('precision_manufacturing','Fabricación','Manufacturing'),('content_cut','Recortes','Cuts'),('straighten','Medidas','Measures'),('calculate','Calculadora','Calculator'),
  ('qr_code_2','Códigos QR','QR codes'),('cable','Cables','Cables'),('battery_full','Baterías','Batteries'),('solar_power','Energía','Energy'),
  ('car_repair','Taller','Garage'),('3d_rotation','3D','3D'),('print','Impresión 3D','3D printing'),('inventory_2','Utilidades','Utilities')]),
 ('science', 'Ciencia', 'Science', 'laboratorio investigación datos experimentos', 'lab research data experiments', [
  ('science','Laboratorio','Lab'),('biotech','Biología','Biology'),('experiment','Experimentos','Experiments'),('psychology','Investigación','Research'),
  ('rocket_launch','Espacio','Space'),('satellite_alt','Satélites','Satellites'),('public','Geografía','Geography'),('thermostat','Temperatura','Temperature'),
  ('calculate','Matemáticas','Mathematics'),('functions','Álgebra','Algebra'),('query_stats','Datos','Data'),('analytics','Resultados','Results'),
  ('lab_research','Investigación de laboratorio','Lab research'),('neurology','Neurociencia','Neuroscience'),('genetics','Genética','Genetics'),('radiology','Física','Physics'),
  ('nest_eco_leaf','Química verde','Green chemistry'),('wb_twilight','Astronomía','Astronomy'),('hub','Redes','Networks'),('lab_profile','Informes','Reports')]),
 ('art', 'Arte y diseño', 'Art & design', 'creatividad dibujo ilustración diseño gráfico', 'creativity drawing illustration graphic design', [
  ('palette','Paleta','Palette'),('brush','Pintura','Painting'),('draw','Dibujo','Drawing'),('design_services','Diseño','Design'),
  ('format_paint','Color','Color'),('gesture','Trazos','Strokes'),('edit','Edición','Editing'),('auto_fix_high','Efectos','Effects'),
  ('texture','Texturas','Textures'),('interests','Formas','Shapes'),('photo_filter','Filtros','Filters'),('colorize','Muestras','Swatches'),
  ('architecture','Planos','Blueprints'),('theater_comedy','Artes escénicas','Performing arts'),('museum','Museos','Museums'),('style','Estilos','Styles'),
  ('edit_square','Bocetos','Sketches'),('layers','Capas','Layers'),('font_download','Tipografías','Fonts'),('stylus_note','Notas a mano','Handwriting')]),
 ('security', 'Seguridad y privado', 'Security & private', 'contraseñas privado confidencial copias de seguridad', 'passwords private confidential backups', [
  ('lock','Privado','Private'),('lock_open','Abierto','Unlocked'),('key','Claves','Keys'),('password','Contraseñas','Passwords'),
  ('shield','Escudo','Shield'),('verified_user','Verificado','Verified'),('security','Seguridad','Security'),('admin_panel_settings','Administración','Admin'),
  ('fingerprint','Biometría','Biometrics'),('visibility_off','Oculto','Hidden'),('vpn_key','VPN','VPN'),('backup','Copias de seguridad','Backups'),
  ('settings_backup_restore','Restaurar','Restore'),('history','Historial','History'),('delete','Papelera','Trash'),('report','Alertas','Alerts'),
  ('gpp_good','Protegido','Protected'),('privacy_tip','Privacidad','Privacy'),('shield_lock','Caja fuerte','Safe'),('policy','Auditoría','Audit')]),
]

def main():
    cp = None
    if '--codepoints' in sys.argv:
        path = sys.argv[sys.argv.index('--codepoints') + 1]
        cp = {l.split()[0] for l in open(path) if l.strip()}
    bad = []; seen_global = {}
    cat_ids = []
    for cid, es, en, kes, ken, items in CATALOGO:
        cat_ids.append(cid)
        seen = set()
        for name, e, n in items:
            if not re.fullmatch(r'[a-z0-9_]{1,32}', name): bad.append(('formato', cid, name))
            if cp is not None and name not in cp: bad.append(('no existe en Material Symbols', cid, name))
            if name in seen: bad.append(('repetido en la categoría', cid, name))
            seen.add(name)
    if bad:
        for b in bad: print('ERROR', *b)
        sys.exit(1)
    root = os.path.join(os.path.dirname(__file__), '..', 'app')
    for lang in ('es', 'en'):
        d = {}
        for cid, es, en, kes, ken, items in CATALOGO:
            d['fi.cat.' + cid] = es if lang == 'es' else en
            d['fi.catkw.' + cid] = kes if lang == 'es' else ken
            for name, e, n in items:
                d.setdefault('fi.i.' + name, e if lang == 'es' else n)
        UI = {'es': {'fi.search':'Buscar icono…','fi.categories':'Categorías','fi.all':'Todos','fi.count':'{0} iconos','fi.none':'Ningún icono coincide'},
              'en': {'fi.search':'Search icon…','fi.categories':'Categories','fi.all':'All','fi.count':'{0} icons','fi.none':'No icon matches'}}
        d.update(UI[lang])
        with open(os.path.join(root, 'i18n', lang, 'foldericons.json'), 'w', encoding='utf-8') as f:
            f.write('{\n' + ',\n'.join(' %s: %s' % (json.dumps(k, ensure_ascii=False), json.dumps(v, ensure_ascii=False)) for k, v in d.items()) + '\n}\n')
    cats = ',\n'.join("    %s: [%s]" % (json.dumps(cid), ', '.join(json.dumps(n) for n, _, _ in items)) for cid, _, _, _, _, items in CATALOGO)
    mod = os.path.join(root, '..', 'src', 'app', 'js', 'files', 'folder-icons.ts')
    src = open(mod, encoding='utf-8').read()
    src = re.sub(r'/\* CATS:BEGIN \*/.*?/\* CATS:END \*/', lambda m: '/* CATS:BEGIN */\n  const CATS = {\n' + cats + '\n  };\n  /* CATS:END */', src, flags=re.S)
    open(mod, 'w', encoding='utf-8').write(src)
    total = len({n for *_, items in CATALOGO for n, _, _ in items})
    print('categorías:', len(CATALOGO), '· iconos distintos:', total, '· entradas:', sum(len(i[-1]) for i in CATALOGO))

main()
