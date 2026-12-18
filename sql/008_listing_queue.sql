ALTER TABLE dadou.items
    ADD COLUMN IF NOT EXISTS show_in_listing_queue boolean NOT NULL DEFAULT false;
