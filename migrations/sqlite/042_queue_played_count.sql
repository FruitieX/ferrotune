-- How many entries right before the playing one were played since the queue
-- started (or was last shuffled). Entries further back were never played:
-- starting a playlist halfway leaves the songs above the tapped one unplayed.
ALTER TABLE play_queues ADD COLUMN played_count INTEGER NOT NULL DEFAULT 0;
