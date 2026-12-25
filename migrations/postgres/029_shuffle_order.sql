-- The play order a live queue's shuffle settled on: one 64-bit key hash per
-- entry (little endian). NULL for plain random shuffles, which only need the seed.
ALTER TABLE play_queues ADD COLUMN shuffle_order BYTEA;
