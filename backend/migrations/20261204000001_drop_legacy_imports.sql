-- Corrige el alcance: NO se migran datos de usuarios existentes ni se importan los JSON.
-- La tabla legacy_imports (idempotencia de la importación) ya no tiene sentido.
-- Es una migración nueva (y no una edición de la 0001) para no romper el checksum si la 0001 ya se aplicó en tu base.
DROP TABLE IF EXISTS legacy_imports;
