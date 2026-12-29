-- Search ignores case, accents and punctuation, and finds words despite typos.
-- Both extensions ship with PostgreSQL. A database's owner may enable them.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- The text that search compares: "Björk’s AC/DC" becomes "bjork s ac dc".
-- unaccent() is only STABLE because its dictionary can be replaced. If a
-- PostgreSQL upgrade changes the rules, REINDEX the indexes below.
CREATE FUNCTION search_text(value TEXT) RETURNS TEXT
    LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE
    RETURN lower(regexp_replace(
        unaccent(value), '[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]+', ' ', 'g'));

DROP INDEX IF EXISTS idx_artists_search_tsv;
DROP INDEX IF EXISTS idx_albums_search_name_tsv;
DROP INDEX IF EXISTS idx_songs_search_title_tsv;

-- Queries must repeat these expressions exactly (src/api/common/search/text.rs).
CREATE INDEX idx_artists_search_words ON artists USING GIN (
    to_tsvector('simple', search_text(name || ' ' || COALESCE(sort_name, '')))
);
CREATE INDEX idx_albums_search_words ON albums USING GIN (
    to_tsvector('simple', search_text(name))
);
CREATE INDEX idx_songs_search_words ON songs USING GIN (
    to_tsvector('simple', search_text(title))
);
CREATE INDEX idx_artists_search_trigrams ON artists USING GIN (
    search_text(name || ' ' || COALESCE(sort_name, '')) gin_trgm_ops
);
CREATE INDEX idx_albums_search_trigrams ON albums USING GIN (
    search_text(name) gin_trgm_ops
);
CREATE INDEX idx_songs_search_trigrams ON songs USING GIN (
    search_text(title) gin_trgm_ops
);
