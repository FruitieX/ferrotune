-- Queue-local moves reference live entry keys, never playlist positions.
ALTER TABLE play_queues ADD COLUMN live_moves_json TEXT;
