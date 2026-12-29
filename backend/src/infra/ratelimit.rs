use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

/// Límite de uso por IP y por ámbito, en memoria (ventana fija), como `lp_rate_limit` de PHP.
/// Se reinicia al reiniciar el servidor; es suficiente para frenar abusos de login y callback.
#[derive(Default)]
pub struct RateLimiter {
    buckets: Mutex<HashMap<String, (u32, Instant)>>,
}

impl RateLimiter {
    /// `true` si se permite; `false` si se superó el límite en la ventana actual.
    pub fn allow(&self, bucket: &str, ip: &str, limit: u32, window: Duration) -> bool {
        let key = format!("{bucket}|{ip}");
        let now = Instant::now();
        let mut map = match self.buckets.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if map.len() > 10_000 {
            map.retain(|_, v| now.duration_since(v.1) < window);
        }
        let entry = map.entry(key).or_insert((0, now));
        if now.duration_since(entry.1) >= window {
            *entry = (0, now);
        }
        if entry.0 >= limit {
            return false;
        }
        entry.0 += 1;
        true
    }
}
