CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

ALTER TABLE dadou.telegram_photo_queue
    ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;

SELECT cron.schedule(
    'dadou-telegram-photo-retry',
    '*/2 * * * *',
    $job$
    SELECT net.http_get(
        url := 'https://la-boutique-a-dadou.vercel.app/api/telegram/resume',
        headers := jsonb_build_object('Authorization', 'Bearer ' || secret.decrypted_secret),
        timeout_milliseconds := 90000
    )
    FROM vault.decrypted_secrets AS secret
    WHERE secret.name = 'dadou_telegram_retry_secret'
      AND EXISTS (
          SELECT 1
          FROM dadou.telegram_photo_queue AS photo
          WHERE NOT EXISTS (
              SELECT 1 FROM dadou.telegram_photo_queue AS earlier
              WHERE earlier.chat_id = photo.chat_id AND earlier.message_id < photo.message_id
          )
          AND (photo.reply IS NOT NULL OR (
              photo.retry_at <= now() AND NOT EXISTS (
                  SELECT 1 FROM dadou.telegram_drafts AS draft
                  WHERE draft.chat_id = photo.chat_id AND draft.expires_at > now()
              )
          ))
      );
    $job$
);
