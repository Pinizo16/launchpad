CREATE TABLE drive_accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, email text NOT NULL, payload_enc text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (user_id, email));
CREATE TABLE storage_settings (user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, mode text NOT NULL DEFAULT 'folder', db_first boolean NOT NULL DEFAULT true);
ALTER TABLE db_files ADD account_id uuid REFERENCES drive_accounts(id), ADD remote_id text;
