-- Herramientas de la IA que usan Google Drive: carpetas de Launchpad y asociación chat ↔ carpeta.
-- Equivale a ai_drive.json de PHP (solo identificadores de carpetas, nunca contenido).

CREATE TABLE ai_drive_state (
    user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    parent_id  text NOT NULL DEFAULT '',  -- Launchpad (raíz de Drive)
    root_id    text NOT NULL DEFAULT '',  -- Launchpad/AI
    chats_id   text NOT NULL DEFAULT '',  -- Launchpad/AI/chats
    memory_id  text NOT NULL DEFAULT '',  -- memory.json
    icons_id   text NOT NULL DEFAULT ''   -- Launchpad/Link Icons
);

-- Carpeta de Drive de cada conversación (también marcada con appProperties.lp_chat en Drive).
CREATE TABLE ai_chat_folders (
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    chat_id    text NOT NULL,
    folder_id  text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, chat_id)
);
