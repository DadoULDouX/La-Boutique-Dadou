BEGIN;

CREATE TABLE IF NOT EXISTS dadou.telegram_photo_queue (
    chat_id bigint NOT NULL,
    message_id bigint NOT NULL,
    file_id text,
    details jsonb NOT NULL,
    retry_at timestamptz NOT NULL DEFAULT now(),
    reply jsonb,
    PRIMARY KEY (chat_id, message_id),
    CHECK ((file_id IS NOT NULL) <> (reply IS NOT NULL))
);

ALTER TABLE dadou.telegram_photo_queue ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON dadou.telegram_photo_queue TO dadou_web;
DROP POLICY IF EXISTS dadou_web_access ON dadou.telegram_photo_queue;
CREATE POLICY dadou_web_access ON dadou.telegram_photo_queue TO dadou_web USING (true) WITH CHECK (true);

COMMIT;
