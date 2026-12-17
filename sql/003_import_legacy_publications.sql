BEGIN;

ALTER TABLE dadou.items ADD COLUMN legacy_published boolean NOT NULL DEFAULT false;

UPDATE dadou.items i
SET legacy_published = true
WHERE i.created_at < '2026-12-17'
  AND i.archived = 0
  AND i.status = 'en_vente'
  AND i.initial_quantity > COALESCE((
      SELECT SUM(s.quantity) FROM dadou.sales s
      WHERE s.item_id = i.id AND s.cancelled_at IS NULL
  ), 0)
  AND NOT EXISTS (
      SELECT 1 FROM dadou.sales s
      WHERE s.item_id = i.id AND s.cancelled_at IS NULL AND s.finalized_at IS NULL
  )
  AND NOT EXISTS (
      SELECT 1 FROM dadou.sale_listing_items li JOIN dadou.sale_listings l ON l.id = li.listing_id
      WHERE li.item_id = i.id AND l.status IN ('active', 'pending')
  );

COMMIT;
