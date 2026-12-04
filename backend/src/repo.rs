//! Acceso a datos de los recursos de usuario en PostgreSQL (equivale a `loadJSON`/`saveJSON` de index.php).
//!
//! - Cada recurso se guarda reemplazando por completo sus filas, dentro de una transacción.
//! - Toda consulta filtra por `user_id`: cada usuario solo accede a sus datos.
//! - Los valores por defecto se siembran una sola vez por usuario (`users.data_seeded_at`).

use std::collections::{BTreeMap, HashMap};

use serde_json::{json, Map, Value};
use sqlx::{PgPool, Postgres, Row, Transaction};

use crate::clean::{self, Alarm, Block, Countdown, Group, HistoryItem, Link, Note, Planner, Search, Section, Task, Usage, UserConfig};
use crate::util::unix_ms;

type Tx<'a> = Transaction<'a, Postgres>;

pub const RESOURCES: [&str; 12] = [
    "links", "sections", "pinned", "usage", "history", "searches", "groups", "config", "planner",
    "notes", "tasks", "countdowns",
];

// ===================================================================== guardar

pub async fn save_resource(tx: &mut Tx<'_>, uid: &str, name: &str, body: &Value) -> Result<(), sqlx::Error> {
    match name {
        "links" => save_links(tx, uid, &clean::links(body)).await,
        "sections" => save_sections(tx, uid, &clean::sections(body)).await,
        "pinned" => save_pinned(tx, uid, &clean::link_list(body, 200)).await,
        "usage" => save_usage(tx, uid, &clean::usage(body, 500)).await,
        "history" => save_history(tx, uid, &clean::history(body, 500)).await,
        "searches" => save_searches(tx, uid, &clean::searches(body, 2000)).await,
        "groups" => save_groups(tx, uid, &clean::groups(body)).await,
        "config" => save_config(tx, uid, &clean::config(body)).await,
        "planner" => save_planner(tx, uid, &clean::planner(body)).await,
        "notes" => save_notes(tx, uid, &clean::notes(body)).await,
        "tasks" => save_tasks(tx, uid, &clean::tasks(body)).await,
        "countdowns" => save_countdowns(tx, uid, &clean::countdowns(body)).await,
        _ => Ok(()),
    }
}

async fn save_sections(tx: &mut Tx<'_>, uid: &str, items: &[Section]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM sections WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, s) in items.iter().enumerate() {
        sqlx::query(
            "INSERT INTO sections (user_id, id, name, pos, sort_order) VALUES ($1::uuid, $2, $3, $4, $5)",
        )
        .bind(uid)
        .bind(&s.id)
        .bind(&s.name)
        .bind(i as i32)
        .bind(s.order)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn save_links(tx: &mut Tx<'_>, uid: &str, items: &[(String, Vec<Link>)]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM links WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    let mut sec: Vec<String> = Vec::new();
    let mut cid: Vec<String> = Vec::new();
    let mut pos: Vec<i32> = Vec::new();
    let mut name: Vec<String> = Vec::new();
    let mut url: Vec<String> = Vec::new();
    let mut img: Vec<String> = Vec::new();
    let mut added: Vec<i64> = Vec::new();
    for (section, list) in items {
        for (i, l) in list.iter().enumerate() {
            sec.push(section.clone());
            cid.push(l.id.clone());
            pos.push(i as i32);
            name.push(l.name.clone());
            url.push(l.url.clone());
            img.push(l.img.clone());
            added.push(l.added);
        }
    }
    if sec.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO links (user_id, section_id, client_id, pos, name, url, img, added_ms) \
         SELECT $1::uuid, t.s, t.c, t.p, t.n, t.u, t.i, NULLIF(t.a, 0) \
         FROM UNNEST($2::text[], $3::text[], $4::int4[], $5::text[], $6::text[], $7::text[], $8::int8[]) \
              AS t(s, c, p, n, u, i, a)",
    )
    .bind(uid)
    .bind(sec)
    .bind(cid)
    .bind(pos)
    .bind(name)
    .bind(url)
    .bind(img)
    .bind(added)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_pinned(tx: &mut Tx<'_>, uid: &str, items: &[Link]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM pinned_links WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, l) in items.iter().enumerate() {
        sqlx::query(
            "INSERT INTO pinned_links (user_id, client_id, pos, name, url, img, added_ms) \
             VALUES ($1::uuid, $2, $3, $4, $5, $6, NULLIF($7::int8, 0))",
        )
        .bind(uid)
        .bind(&l.id)
        .bind(i as i32)
        .bind(&l.name)
        .bind(&l.url)
        .bind(&l.img)
        .bind(l.added)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn save_groups(tx: &mut Tx<'_>, uid: &str, items: &[Group]) -> Result<(), sqlx::Error> {
    // group_links se borra en cascada
    sqlx::query("DELETE FROM link_groups WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, g) in items.iter().enumerate() {
        let gid = sqlx::query_scalar::<_, i64>(
            "INSERT INTO link_groups \
               (user_id, client_id, pos, name, description, icon, created_ms, opens, last_opened_ms, open_log) \
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id",
        )
        .bind(uid)
        .bind(&g.id)
        .bind(i as i32)
        .bind(&g.name)
        .bind(&g.description)
        .bind(&g.icon)
        .bind(g.created)
        .bind(g.opens)
        .bind(g.last_opened)
        .bind(g.open_log.clone())
        .fetch_one(&mut **tx)
        .await?;
        for (j, l) in g.links.iter().enumerate() {
            sqlx::query(
                "INSERT INTO group_links (group_id, client_id, pos, name, url, img, added_ms) \
                 VALUES ($1, $2, $3, $4, $5, $6, NULLIF($7::int8, 0))",
            )
            .bind(gid)
            .bind(&l.id)
            .bind(j as i32)
            .bind(&l.name)
            .bind(&l.url)
            .bind(&l.img)
            .bind(l.added)
            .execute(&mut **tx)
            .await?;
        }
    }
    Ok(())
}

async fn save_usage(tx: &mut Tx<'_>, uid: &str, items: &[Usage]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM link_usage WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    if items.is_empty() {
        return Ok(());
    }
    let url: Vec<String> = items.iter().map(|u| u.url.clone()).collect();
    let name: Vec<String> = items.iter().map(|u| u.name.clone()).collect();
    let img: Vec<String> = items.iter().map(|u| u.img.clone()).collect();
    let count: Vec<i32> = items.iter().map(|u| u.count).collect();
    let last: Vec<i64> = items.iter().map(|u| u.last_used).collect();
    sqlx::query(
        "INSERT INTO link_usage (user_id, url, name, img, use_count, last_used_ms) \
         SELECT $1::uuid, t.u, t.n, t.i, t.c, t.l \
         FROM UNNEST($2::text[], $3::text[], $4::text[], $5::int4[], $6::int8[]) AS t(u, n, i, c, l)",
    )
    .bind(uid)
    .bind(url)
    .bind(name)
    .bind(img)
    .bind(count)
    .bind(last)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_history(tx: &mut Tx<'_>, uid: &str, items: &[HistoryItem]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM link_history WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    if items.is_empty() {
        return Ok(());
    }
    let cid: Vec<String> = items.iter().map(|h| h.id.clone()).collect();
    let pos: Vec<i32> = (0..items.len() as i32).collect();
    let name: Vec<String> = items.iter().map(|h| h.name.clone()).collect();
    let url: Vec<String> = items.iter().map(|h| h.url.clone()).collect();
    let img: Vec<String> = items.iter().map(|h| h.img.clone()).collect();
    let ts: Vec<i64> = items.iter().map(|h| h.timestamp).collect();
    sqlx::query(
        "INSERT INTO link_history (user_id, client_id, pos, name, url, img, ts_ms) \
         SELECT $1::uuid, t.c, t.p, t.n, t.u, t.i, t.s \
         FROM UNNEST($2::text[], $3::int4[], $4::text[], $5::text[], $6::text[], $7::int8[]) \
              AS t(c, p, n, u, i, s)",
    )
    .bind(uid)
    .bind(cid)
    .bind(pos)
    .bind(name)
    .bind(url)
    .bind(img)
    .bind(ts)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_searches(tx: &mut Tx<'_>, uid: &str, items: &[Search]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM search_history WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    if items.is_empty() {
        return Ok(());
    }
    let pos: Vec<i32> = (0..items.len() as i32).collect();
    let q: Vec<String> = items.iter().map(|s| s.q.clone()).collect();
    let ts: Vec<i64> = items.iter().map(|s| s.ts).collect();
    sqlx::query(
        "INSERT INTO search_history (user_id, pos, q, ts_ms) \
         SELECT $1::uuid, t.p, t.q, t.s \
         FROM UNNEST($2::int4[], $3::text[], $4::int8[]) AS t(p, q, s)",
    )
    .bind(uid)
    .bind(pos)
    .bind(q)
    .bind(ts)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_notes(tx: &mut Tx<'_>, uid: &str, items: &[Note]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM notes WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, n) in items.iter().enumerate() {
        sqlx::query(
            "INSERT INTO notes (user_id, client_id, pos, title, body, pinned, updated_at_ms) \
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)",
        )
        .bind(uid)
        .bind(&n.id)
        .bind(i as i32)
        .bind(&n.title)
        .bind(&n.body)
        .bind(n.pinned)
        .bind(n.updated_at)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn save_tasks(tx: &mut Tx<'_>, uid: &str, items: &[Task]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM user_tasks WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, t) in items.iter().enumerate() {
        let due: Option<&str> = if t.due.is_empty() { None } else { Some(t.due.as_str()) };
        sqlx::query(
            "INSERT INTO user_tasks (user_id, client_id, pos, title, done, due, priority, sort_order, done_at_ms) \
             VALUES ($1::uuid, $2, $3, $4, $5, $6::date, $7, $8, $9)",
        )
        .bind(uid)
        .bind(&t.id)
        .bind(i as i32)
        .bind(&t.title)
        .bind(t.done)
        .bind(due)
        .bind(&t.priority)
        .bind(t.order)
        .bind(t.done_at)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn save_countdowns(tx: &mut Tx<'_>, uid: &str, items: &[Countdown]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM countdowns WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, c) in items.iter().enumerate() {
        sqlx::query(
            "INSERT INTO countdowns (user_id, client_id, pos, title, at_ms, emoji, archived) \
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)",
        )
        .bind(uid)
        .bind(&c.id)
        .bind(i as i32)
        .bind(&c.title)
        .bind(c.at)
        .bind(&c.emoji)
        .bind(c.archived)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn insert_block(
    tx: &mut Tx<'_>,
    uid: &str,
    exception_id: Option<i64>,
    base_scope: Option<&str>,
    day: Option<i16>,
    pos: i32,
    b: &Block,
) -> Result<(), sqlx::Error> {
    let remind: Vec<i16> = b.remind.iter().map(|x| *x as i16).collect();
    sqlx::query(
        "INSERT INTO planner_blocks \
           (user_id, exception_id, base_scope, day_index, pos, client_id, block_type, start_time, end_time, minutes, title, remind) \
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
    )
    .bind(uid)
    .bind(exception_id)
    .bind(base_scope)
    .bind(day)
    .bind(pos)
    .bind(&b.id)
    .bind(&b.kind)
    .bind(&b.start)
    .bind(b.end.as_deref())
    .bind(b.minutes)
    .bind(&b.title)
    .bind(remind)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_planner(tx: &mut Tx<'_>, uid: &str, p: &Planner) -> Result<(), sqlx::Error> {
    for table in ["planner_blocks", "planner_exceptions", "planner_settings"] {
        sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1::uuid"))
            .bind(uid)
            .execute(&mut **tx)
            .await?;
    }
    // El ancla se normaliza al lunes de su semana (como lp_clean_planner); sin ancla válida, hoy.
    sqlx::query(
        "INSERT INTO planner_settings (user_id, version, anchor, base_mode, notify_browser, notify_email) \
         VALUES ($1::uuid, 1, \
                 COALESCE($2::date, CURRENT_DATE) - (EXTRACT(ISODOW FROM COALESCE($2::date, CURRENT_DATE))::int - 1), \
                 $3, $4, $5)",
    )
    .bind(uid)
    .bind(p.anchor.as_deref())
    .bind(&p.mode)
    .bind(p.notify_browser)
    .bind(p.notify_email)
    .execute(&mut **tx)
    .await?;

    for (day, list) in &p.week {
        for (i, b) in list.iter().enumerate() {
            insert_block(tx, uid, None, Some("week"), Some(*day as i16), i as i32, b).await?;
        }
    }
    for (day, list) in &p.fortnight {
        for (i, b) in list.iter().enumerate() {
            insert_block(tx, uid, None, Some("fortnight"), Some(*day as i16), i as i32, b).await?;
        }
    }
    for (n, e) in p.exceptions.iter().enumerate() {
        let weekdays: Vec<i16> = e.weekdays.iter().map(|x| *x as i16).collect();
        let eid = sqlx::query_scalar::<_, i64>(
            "INSERT INTO planner_exceptions (user_id, client_id, pos, scope, key_date, label, is_off, weekdays) \
             VALUES ($1::uuid, $2, $3, $4, $5::date, $6, $7, $8) RETURNING id",
        )
        .bind(uid)
        .bind(&e.id)
        .bind(n as i32)
        .bind(&e.scope)
        .bind(&e.key)
        .bind(&e.label)
        .bind(e.off)
        .bind(weekdays)
        .fetch_one(&mut **tx)
        .await?;
        for (i, b) in e.blocks.iter().enumerate() {
            insert_block(tx, uid, Some(eid), None, None, i as i32, b).await?;
        }
    }
    Ok(())
}

async fn insert_alarm(tx: &mut Tx<'_>, uid: &str, pos: i32, a: &Alarm) -> Result<(), sqlx::Error> {
    let date: Option<&str> = if a.date.is_empty() { None } else { Some(a.date.as_str()) };
    sqlx::query(
        "INSERT INTO alarms \
           (user_id, client_id, pos, alarm_time, label, days, alarm_date, kind, enabled, armed_at_ms, \
            sound, email_remind, email_hours_before, email_sent_at_ms, tz) \
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12, $13, $14, $15)",
    )
    .bind(uid)
    .bind(&a.id)
    .bind(pos)
    .bind(&a.time)
    .bind(&a.label)
    .bind(a.days.clone())
    .bind(date)
    .bind(&a.kind)
    .bind(a.enabled)
    .bind(a.armed_at)
    .bind(&a.sound)
    .bind(a.email_remind)
    .bind(a.email_hours)
    .bind(a.email_sent_at)
    .bind(&a.tz)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_config(tx: &mut Tx<'_>, uid: &str, c: &UserConfig) -> Result<(), sqlx::Error> {
    for table in ["user_settings", "work_modes", "folder_icons", "alarms"] {
        sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1::uuid"))
            .bind(uid)
            .execute(&mut **tx)
            .await?;
    }
    let js = |v: &Option<Value>| v.as_ref().map(|x| x.to_string());
    let active: Option<&str> = c.modes.as_ref().map(|(a, _)| a.as_str());
    sqlx::query(
        "INSERT INTO user_settings \
           (user_id, theme, language, density, open_links_in, search_engine, auto_backup, tutorial_done, \
            show_recent, reduce_motion, ai_recommendations, hide_pinned, hide_most_used, max_history, \
            defaults_version, default_section, ai_recommendations_last_run, active_mode_id, \
            sidebar_tabs, panel, news_prefs, clock_prefs, calc, shortcuts) \
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, \
                 $19::jsonb, $20::jsonb, $21::jsonb, $22::jsonb, $23::jsonb, $24::jsonb)",
    )
    .bind(uid)
    .bind(c.theme.as_deref())
    .bind(c.language.as_deref())
    .bind(c.density.as_deref())
    .bind(c.open_links_in.as_deref())
    .bind(c.search_engine.as_deref())
    .bind(c.auto_backup)
    .bind(c.tutorial_done)
    .bind(c.show_recent)
    .bind(c.reduce_motion)
    .bind(c.ai_recommendations)
    .bind(c.hide_pinned)
    .bind(c.hide_most_used)
    .bind(c.max_history)
    .bind(c.defaults_version)
    .bind(c.default_section.as_deref())
    .bind(c.ai_last_run)
    .bind(active)
    .bind(js(&c.sidebar_tabs))
    .bind(js(&c.panel))
    .bind(js(&c.news_prefs))
    .bind(js(&c.clock_prefs))
    .bind(js(&c.calc))
    .bind(js(&c.shortcuts))
    .execute(&mut **tx)
    .await?;

    if let Some((_, list)) = &c.modes {
        for (i, m) in list.iter().enumerate() {
            sqlx::query(
                "INSERT INTO work_modes (user_id, client_id, pos, name, sections, groups, pinned, search_kind, schedule) \
                 VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
            )
            .bind(uid)
            .bind(&m.id)
            .bind(i as i32)
            .bind(&m.name)
            .bind(m.sections.clone())
            .bind(m.groups.clone())
            .bind(m.pinned.clone())
            .bind(&m.search)
            .bind(m.schedule.as_ref().map(|v| v.to_string()))
            .execute(&mut **tx)
            .await?;
        }
    }
    if let Some(icons) = &c.folder_icons {
        for (fid, icon) in icons {
            sqlx::query(
                "INSERT INTO folder_icons (user_id, drive_folder_id, icon) VALUES ($1::uuid, $2, $3)",
            )
            .bind(uid)
            .bind(fid)
            .bind(icon)
            .execute(&mut **tx)
            .await?;
        }
    }
    if let Some(list) = &c.alarms {
        for (i, a) in list.iter().enumerate() {
            insert_alarm(tx, uid, i as i32, a).await?;
        }
    }
    Ok(())
}

// ===================================================================== leer

fn link_json(id: &str, name: &str, url: &str, img: &str, added: i64) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), json!(id));
    m.insert("name".into(), json!(name));
    m.insert("url".into(), json!(url));
    m.insert("img".into(), json!(img));
    if added > 0 {
        m.insert("added".into(), json!(added));
    }
    Value::Object(m)
}

pub async fn load_sections(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, String, i32)>(
        "SELECT id, name, sort_order FROM sections WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|(id, name, order)| json!({ "id": id, "name": name, "order": order }))
            .collect(),
    ))
}

pub async fn load_links(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let section_ids = sqlx::query_scalar::<_, String>(
        "SELECT id FROM sections WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    let rows = sqlx::query_as::<_, (String, String, String, String, String, i64)>(
        "SELECT section_id, client_id, name, url, img, COALESCE(added_ms, 0) \
         FROM links WHERE user_id = $1::uuid ORDER BY section_id, pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    let mut map: Map<String, Value> = Map::new();
    // Cada sección aparece aunque no tenga enlaces (el cliente espera la clave).
    for id in section_ids {
        map.insert(id, Value::Array(Vec::new()));
    }
    for (section, id, name, url, img, added) in rows {
        let entry = map.entry(section).or_insert_with(|| Value::Array(Vec::new()));
        if let Value::Array(list) = entry {
            list.push(link_json(&id, &name, &url, &img, added));
        }
    }
    Ok(Value::Object(map))
}

pub async fn load_pinned(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, String, String, String, i64)>(
        "SELECT client_id, name, url, img, COALESCE(added_ms, 0) \
         FROM pinned_links WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|(id, name, url, img, added)| link_json(&id, &name, &url, &img, added))
            .collect(),
    ))
}

pub async fn load_groups(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let groups = sqlx::query_as::<_, (i64, String, String, String, String, i64, i32, i64, Vec<i64>)>(
        "SELECT id, client_id, name, description, icon, created_ms, opens, last_opened_ms, open_log \
         FROM link_groups WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    let links = sqlx::query_as::<_, (i64, String, String, String, String, i64)>(
        "SELECT gl.group_id, gl.client_id, gl.name, gl.url, gl.img, COALESCE(gl.added_ms, 0) \
         FROM group_links gl JOIN link_groups g ON g.id = gl.group_id \
         WHERE g.user_id = $1::uuid ORDER BY gl.group_id, gl.pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    let mut by_group: HashMap<i64, Vec<Value>> = HashMap::new();
    for (gid, id, name, url, img, added) in links {
        by_group
            .entry(gid)
            .or_default()
            .push(link_json(&id, &name, &url, &img, added));
    }
    let out: Vec<Value> = groups
        .into_iter()
        .map(|(gid, id, name, description, icon, created, opens, last, log)| {
            json!({
                "id": id,
                "name": name,
                "description": description,
                "icon": icon,
                "links": by_group.remove(&gid).unwrap_or_default(),
                "created": created,
                "opens": opens,
                "lastOpened": last,
                "openLog": log,
            })
        })
        .collect();
    Ok(Value::Array(out))
}

pub async fn load_usage(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, String, String, i32, i64)>(
        "SELECT url, name, img, use_count, last_used_ms FROM link_usage \
         WHERE user_id = $1::uuid ORDER BY use_count DESC, last_used_ms DESC",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    let mut map = Map::new();
    for (url, name, img, count, last) in rows {
        map.insert(
            url.clone(),
            json!({ "name": name, "url": url, "img": img, "count": count, "lastUsed": last }),
        );
    }
    Ok(Value::Object(map))
}

pub async fn load_history(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, String, String, String, i64)>(
        "SELECT client_id, name, url, img, ts_ms FROM link_history \
         WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|(id, name, url, img, ts)| {
                json!({ "id": id, "name": name, "url": url, "img": img, "timestamp": ts })
            })
            .collect(),
    ))
}

pub async fn load_searches(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, i64)>(
        "SELECT q, ts_ms FROM search_history WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|(q, ts)| json!({ "q": q, "ts": ts }))
            .collect(),
    ))
}

pub async fn load_notes(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, String, String, bool, i64)>(
        "SELECT client_id, title, body, pinned, updated_at_ms FROM notes \
         WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|(id, title, body, pinned, at)| {
                json!({ "id": id, "title": title, "body": body, "pinned": pinned, "updatedAt": at })
            })
            .collect(),
    ))
}

pub async fn load_tasks(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, String, bool, String, String, i32, i64)>(
        "SELECT client_id, title, done, COALESCE(due::text, ''), priority, sort_order, done_at_ms \
         FROM user_tasks WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|(id, title, done, due, priority, order, done_at)| {
                json!({
                    "id": id, "title": title, "done": done, "due": due,
                    "priority": priority, "order": order, "doneAt": done_at
                })
            })
            .collect(),
    ))
}

pub async fn load_countdowns(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query_as::<_, (String, String, i64, String, bool)>(
        "SELECT client_id, title, at_ms, emoji, archived FROM countdowns \
         WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    Ok(Value::Array(
        rows.into_iter()
            .map(|(id, title, at, emoji, archived)| {
                json!({ "id": id, "title": title, "at": at, "emoji": emoji, "archived": archived })
            })
            .collect(),
    ))
}

fn block_json(
    id: String,
    kind: String,
    start: String,
    end: Option<String>,
    minutes: Option<i32>,
    title: String,
    remind: Vec<i16>,
) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), json!(id));
    m.insert("type".into(), json!(kind));
    m.insert("start".into(), json!(start));
    m.insert("title".into(), json!(title));
    if let Some(e) = end {
        m.insert("end".into(), json!(e));
    }
    if let Some(n) = minutes {
        m.insert("minutes".into(), json!(n));
    }
    m.insert("remind".into(), json!(remind));
    Value::Object(m)
}

pub async fn load_planner(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let settings = sqlx::query_as::<_, (String, String, bool, bool)>(
        "SELECT anchor::text, base_mode, notify_browser, notify_email \
         FROM planner_settings WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(pool)
    .await?;
    let (anchor, mode, nb, ne) = match settings {
        Some(s) => s,
        None => {
            let a = sqlx::query_scalar::<_, String>(
                "SELECT (CURRENT_DATE - (EXTRACT(ISODOW FROM CURRENT_DATE)::int - 1))::text",
            )
            .fetch_one(pool)
            .await?;
            (a, "week".to_string(), true, false)
        }
    };

    type BlockRow = (
        Option<i64>,
        Option<String>,
        Option<i16>,
        String,
        String,
        String,
        Option<String>,
        Option<i32>,
        String,
        Vec<i16>,
    );
    let rows = sqlx::query_as::<_, BlockRow>(
        "SELECT exception_id, base_scope, day_index, client_id, block_type, start_time, end_time, \
                minutes, title, remind \
         FROM planner_blocks WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    let mut week: BTreeMap<i16, Vec<Value>> = BTreeMap::new();
    let mut fortnight: BTreeMap<i16, Vec<Value>> = BTreeMap::new();
    let mut by_exception: HashMap<i64, Vec<Value>> = HashMap::new();
    for (exception_id, scope, day, id, kind, start, end, minutes, title, remind) in rows {
        let b = block_json(id, kind, start, end, minutes, title, remind);
        match (exception_id, scope.as_deref(), day) {
            (Some(eid), _, _) => by_exception.entry(eid).or_default().push(b),
            (None, Some("week"), Some(d)) => week.entry(d).or_default().push(b),
            (None, Some("fortnight"), Some(d)) => fortnight.entry(d).or_default().push(b),
            _ => {}
        }
    }

    let exceptions = sqlx::query_as::<_, (i64, String, String, String, String, bool, Vec<i16>)>(
        "SELECT id, client_id, scope, key_date::text, label, is_off, weekdays \
         FROM planner_exceptions WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    let ex: Vec<Value> = exceptions
        .into_iter()
        .map(|(eid, id, scope, key, label, off, weekdays)| {
            json!({
                "id": id, "scope": scope, "key": key, "label": label, "off": off,
                "weekdays": weekdays, "blocks": by_exception.remove(&eid).unwrap_or_default()
            })
        })
        .collect();

    let to_map = |m: BTreeMap<i16, Vec<Value>>| {
        let mut out = Map::new();
        for (d, list) in m {
            out.insert(d.to_string(), Value::Array(list));
        }
        Value::Object(out)
    };
    Ok(json!({
        "v": 1,
        "anchor": anchor,
        "base": { "mode": mode, "week": to_map(week), "fortnight": to_map(fortnight) },
        "exceptions": ex,
        "notify": { "browser": nb, "email": ne },
    }))
}

pub async fn load_config(pool: &PgPool, uid: &str) -> Result<Value, sqlx::Error> {
    let mut out = Map::new();
    let row = sqlx::query(
        "SELECT auto_backup, tutorial_done, show_recent, reduce_motion, ai_recommendations, hide_pinned, \
                hide_most_used, theme, language, density, open_links_in, search_engine, max_history, \
                ai_recommendations_last_run, defaults_version, default_section, active_mode_id, \
                sidebar_tabs::text AS sidebar_tabs, panel::text AS panel, news_prefs::text AS news_prefs, \
                clock_prefs::text AS clock_prefs, calc::text AS calc, shortcuts::text AS shortcuts \
         FROM user_settings WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(pool)
    .await?;

    let mut modes_active: Option<String> = None;
    if let Some(r) = row {
        for (key, col) in [
            ("autoBackup", "auto_backup"),
            ("tutorialDone", "tutorial_done"),
            ("showRecent", "show_recent"),
            ("reduceMotion", "reduce_motion"),
            ("aiRecommendations", "ai_recommendations"),
            ("hidePinned", "hide_pinned"),
            ("hideMostUsed", "hide_most_used"),
        ] {
            if let Some(b) = r.try_get::<Option<bool>, _>(col)? {
                out.insert(key.to_string(), json!(b));
            }
        }
        for (key, col) in [
            ("theme", "theme"),
            ("language", "language"),
            ("density", "density"),
            ("openLinksIn", "open_links_in"),
            ("searchEngine", "search_engine"),
            ("defaultSection", "default_section"),
        ] {
            if let Some(s) = r.try_get::<Option<String>, _>(col)? {
                out.insert(key.to_string(), json!(s));
            }
        }
        if let Some(n) = r.try_get::<Option<i32>, _>("max_history")? {
            out.insert("maxHistory".into(), json!(n));
        }
        if let Some(n) = r.try_get::<Option<i64>, _>("ai_recommendations_last_run")? {
            out.insert("aiRecommendationsLastRun".into(), json!(n));
        }
        if let Some(n) = r.try_get::<Option<i32>, _>("defaults_version")? {
            out.insert("defaultsVersion".into(), json!(n));
        }
        for (key, col) in [
            ("sidebarTabs", "sidebar_tabs"),
            ("panel", "panel"),
            ("newsPrefs", "news_prefs"),
            ("clockPrefs", "clock_prefs"),
            ("calc", "calc"),
            ("shortcuts", "shortcuts"),
        ] {
            if let Some(t) = r.try_get::<Option<String>, _>(col)? {
                if let Ok(v) = serde_json::from_str::<Value>(&t) {
                    out.insert(key.to_string(), v);
                }
            }
        }
        modes_active = r.try_get::<Option<String>, _>("active_mode_id")?;
    }

    if let Some(active) = modes_active {
        type ModeRow = (
            String,
            String,
            Option<Vec<String>>,
            Option<Vec<String>>,
            Option<Vec<String>>,
            String,
            Option<String>,
        );
        let rows = sqlx::query_as::<_, ModeRow>(
            "SELECT client_id, name, sections, groups, pinned, search_kind, schedule::text \
             FROM work_modes WHERE user_id = $1::uuid ORDER BY pos",
        )
        .bind(uid)
        .fetch_all(pool)
        .await?;
        let list: Vec<Value> = rows
            .into_iter()
            .map(|(id, name, sections, groups, pinned, search, schedule)| {
                let sched = schedule
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    .unwrap_or(Value::Null);
                json!({
                    "id": id, "name": name, "sections": sections, "groups": groups,
                    "pinned": pinned, "search": search, "schedule": sched
                })
            })
            .collect();
        out.insert("modes".into(), json!({ "activeId": active, "list": list }));
    }

    type AlarmRow = (
        String,
        String,
        String,
        Vec<i16>,
        Option<String>,
        String,
        bool,
        i64,
        String,
        bool,
        i32,
        i64,
        String,
    );
    let alarms = sqlx::query_as::<_, AlarmRow>(
        "SELECT client_id, alarm_time, label, days, alarm_date::text, kind, enabled, armed_at_ms, sound, \
                email_remind, email_hours_before, email_sent_at_ms, tz \
         FROM alarms WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    if !alarms.is_empty() {
        let list: Vec<Value> = alarms
            .into_iter()
            .map(|(id, time, label, days, date, kind, enabled, armed, sound, er, eh, es, tz)| {
                json!({
                    "id": id, "time": time, "label": label, "days": days,
                    "date": date.unwrap_or_default(), "kind": kind, "enabled": enabled,
                    "armedAt": armed, "sound": sound, "emailRemind": er,
                    "emailHoursBefore": eh, "emailSentAt": es, "tz": tz
                })
            })
            .collect();
        out.insert("alarms".into(), Value::Array(list));
    }

    let icons = sqlx::query_as::<_, (String, String)>(
        "SELECT drive_folder_id, icon FROM folder_icons WHERE user_id = $1::uuid ORDER BY drive_folder_id",
    )
    .bind(uid)
    .fetch_all(pool)
    .await?;
    if !icons.is_empty() {
        let mut m = Map::new();
        for (fid, icon) in icons {
            m.insert(fid, json!(icon));
        }
        out.insert("folderIcons".into(), Value::Object(m));
    }
    Ok(Value::Object(out))
}

pub async fn load_resource(pool: &PgPool, uid: &str, name: &str) -> Result<Value, sqlx::Error> {
    match name {
        "links" => load_links(pool, uid).await,
        "sections" => load_sections(pool, uid).await,
        "pinned" => load_pinned(pool, uid).await,
        "usage" => load_usage(pool, uid).await,
        "history" => load_history(pool, uid).await,
        "searches" => load_searches(pool, uid).await,
        "groups" => load_groups(pool, uid).await,
        "config" => load_config(pool, uid).await,
        "planner" => load_planner(pool, uid).await,
        "notes" => load_notes(pool, uid).await,
        "tasks" => load_tasks(pool, uid).await,
        "countdowns" => load_countdowns(pool, uid).await,
        _ => Ok(Value::Null),
    }
}

// ===================================================================== siembra y borrado

/// Valores por defecto de `getDefaults()` (index.php).
fn defaults() -> Vec<(&'static str, Value)> {
    vec![
        (
            "links",
            json!({
                "busqueda": [
                    { "id": "d1", "name": "Google", "url": "https://www.google.com/",
                      "img": "https://www.google.com/s2/favicons?domain=google.com&sz=128" }
                ],
                "comunicacion": [
                    { "id": "d2", "name": "Gmail", "url": "https://mail.google.com/",
                      "img": "https://www.gstatic.com/images/branding/product/2x/gmail_2020q4_48dp.png" }
                ],
                "productividad": [
                    { "id": "d3", "name": "Drive", "url": "https://drive.google.com/",
                      "img": "https://www.gstatic.com/images/branding/product/2x/drive_2020q4_48dp.png" },
                    { "id": "d4", "name": "Calendar", "url": "https://calendar.google.com/",
                      "img": "https://www.gstatic.com/images/branding/product/2x/calendar_2020q4_48dp.png" },
                    { "id": "d5", "name": "Keep", "url": "https://keep.google.com/",
                      "img": "https://www.gstatic.com/images/branding/product/2x/keep_48dp.png" }
                ],
                "entretenimiento": [
                    { "id": "d6", "name": "YouTube", "url": "https://www.youtube.com/",
                      "img": "https://www.google.com/s2/favicons?domain=youtube.com&sz=128" }
                ]
            }),
        ),
        (
            "sections",
            json!([
                { "id": "busqueda", "name": "Búsqueda", "order": 0 },
                { "id": "comunicacion", "name": "Comunicación", "order": 1 },
                { "id": "productividad", "name": "Productividad", "order": 2 },
                { "id": "entretenimiento", "name": "Entretenimiento", "order": 3 }
            ]),
        ),
        ("pinned", json!([])),
        ("usage", json!({})),
        ("history", json!([])),
        ("searches", json!([])),
        ("groups", json!([])),
        ("planner", Value::Null),
        ("notes", json!([])),
        ("tasks", json!([])),
        ("countdowns", json!([])),
        (
            "config",
            json!({
                "theme": "dark", "language": "auto", "autoBackup": true,
                "maxHistory": 100, "defaultsVersion": 3, "tutorialDone": false
            }),
        ),
    ]
}

async fn seed_defaults(tx: &mut Tx<'_>, uid: &str) -> Result<(), sqlx::Error> {
    for (name, value) in defaults() {
        save_resource(tx, uid, name, &value).await?;
    }
    Ok(())
}

/// Siembra los datos por defecto la primera vez que se leen (equivale a "el fichero no existía").
pub async fn ensure_seeded(pool: &PgPool, uid: &str) -> Result<(), sqlx::Error> {
    let seeded = sqlx::query_scalar::<_, bool>(
        "SELECT data_seeded_at IS NOT NULL FROM users WHERE id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(pool)
    .await?
    .unwrap_or(true);
    if seeded {
        return Ok(());
    }
    let mut tx = pool.begin().await?;
    let fresh = sqlx::query(
        "UPDATE users SET data_seeded_at = now() WHERE id = $1::uuid AND data_seeded_at IS NULL",
    )
    .bind(uid)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        == 1;
    if fresh {
        seed_defaults(&mut tx, uid).await?;
    }
    tx.commit().await
}

/// `wipe`: borra todos los datos del usuario y vuelve a los valores por defecto.
pub async fn wipe(pool: &PgPool, uid: &str) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    for table in [
        "sections", "links", "pinned_links", "link_groups", "link_usage", "link_history",
        "search_history", "notes", "user_tasks", "countdowns", "planner_blocks",
        "planner_exceptions", "planner_settings", "user_settings", "work_modes", "folder_icons",
        "alarms", "folder_size_cache",
    ] {
        sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1::uuid"))
            .bind(uid)
            .execute(&mut *tx)
            .await?;
    }
    seed_defaults(&mut tx, uid).await?;
    sqlx::query("UPDATE users SET data_seeded_at = now() WHERE id = $1::uuid")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

/// `track`: suma uso del enlace y lo añade al historial (respetando `maxHistory`) en una sola transacción.
pub async fn track(pool: &PgPool, uid: &str, l: &Link) -> Result<(), sqlx::Error> {
    let now_ms = unix_ms();
    let mut tx = pool.begin().await?;
    // Bloqueo por usuario (equivale a lp_with_lock 'track')
    sqlx::query("SELECT 1 FROM users WHERE id = $1::uuid FOR UPDATE")
        .bind(uid)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        "INSERT INTO link_usage (user_id, url, name, img, use_count, last_used_ms) \
         VALUES ($1::uuid, $2, $3, $4, 1, $5) \
         ON CONFLICT (user_id, url) DO UPDATE SET \
             use_count = link_usage.use_count + 1, \
             last_used_ms = EXCLUDED.last_used_ms, \
             name = EXCLUDED.name, \
             img = CASE WHEN EXCLUDED.img <> '' THEN EXCLUDED.img ELSE link_usage.img END",
    )
    .bind(uid)
    .bind(&l.url)
    .bind(&l.name)
    .bind(&l.img)
    .bind(now_ms)
    .execute(&mut *tx)
    .await?;
    // Se conservan las 500 más usadas
    sqlx::query(
        "DELETE FROM link_usage WHERE user_id = $1::uuid AND url IN ( \
             SELECT url FROM link_usage WHERE user_id = $1::uuid \
             ORDER BY use_count DESC, last_used_ms DESC OFFSET 500)",
    )
    .bind(uid)
    .execute(&mut *tx)
    .await?;

    let max = sqlx::query_scalar::<_, Option<i32>>(
        "SELECT max_history FROM user_settings WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?
    .flatten()
    .unwrap_or(100)
    .clamp(1, 500);

    sqlx::query("UPDATE link_history SET pos = pos + 1 WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO link_history (user_id, client_id, pos, name, url, img, ts_ms) \
         VALUES ($1::uuid, $2, 0, $3, $4, $5, $6)",
    )
    .bind(uid)
    .bind(crate::util::uuid_v4())
    .bind(&l.name)
    .bind(&l.url)
    .bind(&l.img)
    .bind(now_ms)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM link_history WHERE user_id = $1::uuid AND pos >= $2")
        .bind(uid)
        .bind(max)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}
