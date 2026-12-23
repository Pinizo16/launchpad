/**
 * Launchpad — selector ampliado de iconos de carpeta (catálogo buscable y agrupado). Se carga solo al abrir un selector
 * (módulo «foldericons» de ext.js, con sus textos i18n/foldericons.{es,en}.json).
 *   LPFolderIcons.mount(host, { value, onSelect(name) }) → { destroy() }
 * El valor es un nombre de Material Symbols ([a-z0-9_], ≤ 32 para dejar sitio a «__rrggbb»; ver clean.rs). Las categorías se
 * generan con scripts/gen-folder-icons.py (que valida cada nombre contra la lista oficial de glifos): no editar a mano el
 * bloque CATS.
 */
(function () {
  'use strict';
  /* CATS:BEGIN */
  const CATS = {
    "general": ["folder", "folder_open", "folder_special", "folder_shared", "create_new_folder", "topic", "drive_file_move", "inventory_2", "archive", "bookmark", "star", "favorite", "label", "push_pin", "flag", "cloud", "bolt", "category", "apps", "home_storage"],
    "work": ["work", "business_center", "apartment", "corporate_fare", "badge", "groups", "handshake", "assignment", "task_alt", "event_note", "calendar_month", "schedule", "mail", "contacts", "print", "request_quote", "analytics", "trending_up", "campaign", "support_agent"],
    "study": ["school", "menu_book", "auto_stories", "local_library", "history_edu", "edit_note", "quiz", "psychology", "calculate", "functions", "translate", "draw", "science", "biotech", "architecture", "workspace_premium", "lightbulb", "format_quote", "book", "collections_bookmark"],
    "projects": ["rocket_launch", "flag", "target", "view_kanban", "account_tree", "timeline", "checklist", "lightbulb", "construction", "engineering", "handyman", "dashboard", "route", "hub", "extension", "deployed_code", "layers", "widgets", "emoji_objects", "stacks"],
    "docs": ["description", "article", "picture_as_pdf", "contract", "receipt_long", "receipt", "assignment", "draft", "note_stack", "sticky_note_2", "attach_file", "content_paste", "gavel", "policy", "summarize", "scanner", "fact_check", "table_chart", "slideshow", "menu_book"],
    "photos": ["photo_library", "photo_camera", "image", "collections", "photo_album", "landscape", "portrait", "camera_roll", "filter_vintage", "wallpaper", "panorama", "burst_mode", "screenshot_monitor", "face", "hdr_strong", "add_a_photo", "imagesearch_roller", "camera", "brush", "photo_size_select_large"],
    "music": ["music_note", "library_music", "queue_music", "album", "audiotrack", "headphones", "piano", "mic", "podcasts", "graphic_eq", "radio", "speaker", "volume_up", "lyrics", "music_video", "artist", "equalizer", "voice_chat", "stadium", "theater_comedy"],
    "video": ["movie", "videocam", "video_library", "theaters", "live_tv", "smart_display", "slow_motion_video", "animation", "subtitles", "videogame_asset", "screen_record", "movie_edit", "tv", "local_movies", "cast", "mms", "hd", "timer", "play_circle", "airplay"],
    "finance": ["payments", "account_balance", "account_balance_wallet", "savings", "credit_card", "receipt_long", "request_quote", "currency_exchange", "euro", "attach_money", "trending_up", "pie_chart", "query_stats", "real_estate_agent", "calculate", "paid", "price_check", "monetization_on", "percent", "contract"],
    "travel": ["flight", "luggage", "hotel", "beach_access", "map", "explore", "travel_explore", "directions_car", "train", "directions_bus", "directions_boat", "two_wheeler", "pedal_bike", "hiking", "camping", "public", "location_on", "terrain", "sailing", "local_airport"],
    "code": ["code", "terminal", "data_object", "database", "dns", "cloud_sync", "api", "bug_report", "integration_instructions", "webhook", "developer_mode", "memory", "devices", "computer", "smartphone", "router", "storage", "security", "commit", "web"],
    "games": ["sports_esports", "videogame_asset", "casino", "extension", "toys", "smart_toy", "joystick", "swords", "chess", "trophy", "military_tech", "rocket", "stadia_controller", "psychology_alt", "mood", "celebration", "castle", "sports_score", "nest_remote", "movie_filter"],
    "health": ["favorite", "health_and_safety", "medical_services", "medication", "vaccines", "monitor_heart", "fitness_center", "directions_run", "self_improvement", "spa", "sports_soccer", "sports_basketball", "sports_tennis", "pool", "sports_martial_arts", "nutrition", "bedtime", "psychiatry", "stethoscope", "emergency"],
    "home": ["home", "family_restroom", "child_care", "pets", "cottage", "chair", "bed", "kitchen", "bathtub", "yard", "garage", "cleaning_services", "roofing", "key", "lightbulb", "electrical_services", "cake", "volunteer_activism", "elderly", "house"],
    "food": ["restaurant", "restaurant_menu", "lunch_dining", "local_pizza", "bakery_dining", "cake", "ramen_dining", "coffee", "local_bar", "wine_bar", "sports_bar", "egg", "nutrition", "icecream", "set_meal", "kitchen", "outdoor_grill", "soup_kitchen", "tapas", "shopping_basket"],
    "nature": ["park", "forest", "eco", "grass", "local_florist", "water_drop", "waves", "sunny", "nights_stay", "cloud", "thunderstorm", "ac_unit", "landscape", "pets", "emoji_nature", "cruelty_free", "sailing", "compost", "recycling", "agriculture"],
    "shopping": ["shopping_cart", "shopping_bag", "storefront", "local_mall", "sell", "loyalty", "redeem", "local_offer", "checkroom", "watch", "diamond", "local_shipping", "inventory", "package_2", "volunteer_activism", "list_alt", "receipt", "price_change", "barcode", "devices"],
    "people": ["person", "group", "groups", "diversity_3", "contacts", "chat", "forum", "mail", "share", "public", "thumb_up", "emoji_events", "celebration", "cake", "favorite", "record_voice_over", "supervisor_account", "person_search", "mood", "call"],
    "tools": ["build", "handyman", "settings", "tune", "construction", "hardware", "plumbing", "carpenter", "precision_manufacturing", "content_cut", "straighten", "calculate", "qr_code_2", "cable", "battery_full", "solar_power", "car_repair", "3d_rotation", "print", "inventory_2"],
    "science": ["science", "biotech", "experiment", "psychology", "rocket_launch", "satellite_alt", "public", "thermostat", "calculate", "functions", "query_stats", "analytics", "lab_research", "neurology", "genetics", "radiology", "nest_eco_leaf", "wb_twilight", "hub", "lab_profile"],
    "art": ["palette", "brush", "draw", "design_services", "format_paint", "gesture", "edit", "auto_fix_high", "texture", "interests", "photo_filter", "colorize", "architecture", "theater_comedy", "museum", "style", "edit_square", "layers", "font_download", "stylus_note"],
    "security": ["lock", "lock_open", "key", "password", "shield", "verified_user", "security", "admin_panel_settings", "fingerprint", "visibility_off", "vpn_key", "backup", "settings_backup_restore", "history", "delete", "report", "gpp_good", "privacy_tip", "shield_lock", "policy"]
  };
  /* CATS:END */
  const ORDER = Object.keys(CATS);

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const human = (name) => name.replace(/_/g, ' ');

  /** ¿Encaja el icono con la consulta? Cada palabra debe aparecer en el nombre, la etiqueta, la categoría o sus palabras clave. */
  function matches(q, hay) {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    return words.every((w) => hay.indexOf(w) >= 0);
  }

  function mount(host, o) {
    o = o || {};
    const I = window.LPI18n;
    const tr = o.t || ((k) => (I && I.t ? I.t(k) : k));
    const label = (name) => { const k = 'fi.i.' + name, v = tr(k); return v && v !== k ? v : human(name); };
    const catName = (id) => tr('fi.cat.' + id);
    let selected = o.value || '', cat = '', query = '';
    const uid = 'fi' + Math.random().toString(36).slice(2, 8);

    host.classList.add('fi-host');
    host.innerHTML = '';
    const search = document.createElement('input');
    search.type = 'search'; search.className = 'fi-search'; search.id = uid + '-q';
    search.placeholder = tr('fi.search'); search.setAttribute('aria-label', tr('fi.search')); search.autocomplete = 'off';
    const chips = document.createElement('div'); chips.className = 'fi-cats'; chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', tr('fi.categories'));
    const grid = document.createElement('div'); grid.className = 'fi-grid';
    const status = document.createElement('div'); status.className = 'fi-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    host.append(search, chips, status, grid);

    // índice de búsqueda: una cadena normalizada por (icono, categoría)
    const index = [];
    ORDER.forEach((id) => CATS[id].forEach((name) => {
      index.push({ name: name, cat: id, hay: norm([name.replace(/_/g, ' '), label(name), catName(id), tr('fi.catkw.' + id)].join(' ')) });
    }));

    function chip(id, text) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'fi-chip'; b.textContent = text; b.dataset.cat = id;
      b.setAttribute('aria-pressed', cat === id ? 'true' : 'false');
      b.addEventListener('click', () => { cat = id; paint(); });
      return b;
    }
    function paint() {
      chips.innerHTML = '';
      chips.append(chip('', tr('fi.all')));
      ORDER.forEach((id) => chips.append(chip(id, catName(id))));
      const seen = new Set(), shown = [];
      index.forEach((e) => {
        if (cat && e.cat !== cat) return;
        if (!matches(query, e.hay)) return;
        if (seen.has(e.name)) return; // un icono que está en varias categorías se muestra una sola vez
        seen.add(e.name); shown.push(e.name);
      });
      grid.innerHTML = '';
      shown.forEach((name) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'icon-opt' + (name === selected ? ' selected' : ''); b.dataset.icon = name;
        b.title = label(name); b.setAttribute('aria-label', label(name)); b.setAttribute('aria-pressed', name === selected ? 'true' : 'false');
        b.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">' + name + '</span>';
        b.addEventListener('click', () => {
          selected = name;
          grid.querySelectorAll('.icon-opt').forEach((x) => { const on = x === b; x.classList.toggle('selected', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); });
          if (o.onSelect) o.onSelect(name);
        });
        grid.append(b);
      });
      status.textContent = shown.length ? tr('fi.count').replace('{0}', String(shown.length)) : tr('fi.none');
    }
    search.addEventListener('input', () => { query = search.value; paint(); });
    paint();
    return { destroy() { host.innerHTML = ''; host.classList.remove('fi-host'); } };
  }

  window.LPFolderIcons = { mount: mount, CATS: CATS, _t: { norm: norm, matches: matches } };
})();
