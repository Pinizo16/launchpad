CREATE TABLE db_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES db_files(id) ON DELETE CASCADE,
  name text NOT NULL, mime text NOT NULL, data bytea,
  size bigint NOT NULL DEFAULT 0,
  modified timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON db_files (user_id, parent_id);
