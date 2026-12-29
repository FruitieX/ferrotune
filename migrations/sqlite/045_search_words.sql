-- The words in the search indexes, to find the ones close to a typo. These are
-- views of the full-text indexes and store nothing themselves.
CREATE VIRTUAL TABLE songs_words USING fts5vocab(songs_fts, row);
CREATE VIRTUAL TABLE albums_words USING fts5vocab(albums_fts, row);
CREATE VIRTUAL TABLE artists_words USING fts5vocab(artists_fts, row);
