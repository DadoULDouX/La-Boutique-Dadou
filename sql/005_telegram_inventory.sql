BEGIN;

ALTER TABLE dadou.items ADD COLUMN IF NOT EXISTS barcode text;
CREATE INDEX IF NOT EXISTS items_barcode_idx
    ON dadou.items (barcode) WHERE archived=0 AND barcode IS NOT NULL;

CREATE TABLE IF NOT EXISTS dadou.telegram_drafts (
    chat_id bigint PRIMARY KEY,
    draft_id text NOT NULL,
    payload jsonb NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS dadou.telegram_updates (
    update_id bigint PRIMARY KEY,
    reply jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE dadou.telegram_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dadou.telegram_updates ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON dadou.telegram_drafts TO dadou_web;
GRANT SELECT, INSERT, DELETE ON dadou.telegram_updates TO dadou_web;
DROP POLICY IF EXISTS dadou_web_access ON dadou.telegram_drafts;
CREATE POLICY dadou_web_access ON dadou.telegram_drafts TO dadou_web USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS dadou_web_access ON dadou.telegram_updates;
CREATE POLICY dadou_web_access ON dadou.telegram_updates TO dadou_web USING (true) WITH CHECK (true);

COMMIT;
