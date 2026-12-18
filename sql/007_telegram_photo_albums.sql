BEGIN;

ALTER TABLE dadou.telegram_photo_queue
    ADD COLUMN IF NOT EXISTS extra_file_ids text[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS dadou.telegram_photo_albums (
    chat_id bigint NOT NULL,
    album_id text NOT NULL,
    message_id bigint NOT NULL,
    photos jsonb NOT NULL,
    details jsonb NOT NULL,
    queued boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (chat_id, album_id)
);

ALTER TABLE dadou.telegram_photo_albums ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON dadou.telegram_photo_albums TO dadou_web;
DROP POLICY IF EXISTS dadou_web_access ON dadou.telegram_photo_albums;
CREATE POLICY dadou_web_access ON dadou.telegram_photo_albums TO dadou_web USING (true) WITH CHECK (true);

COMMIT;
