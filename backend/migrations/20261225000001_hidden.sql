CREATE TABLE hidden_files (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, file_id text NOT NULL, PRIMARY KEY (user_id, file_id));
