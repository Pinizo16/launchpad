ALTER TABLE db_files ADD starred boolean NOT NULL DEFAULT false, ADD trashed_at timestamptz, ADD pin uuid REFERENCES drive_accounts(id) ON DELETE SET NULL;
ALTER TABLE drive_accounts ADD alias text NOT NULL DEFAULT '', ADD paused boolean NOT NULL DEFAULT false, ADD reserve_gb int NOT NULL DEFAULT 0;
ALTER TABLE storage_settings ADD purge_days int NOT NULL DEFAULT 0;
