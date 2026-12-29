//! Matching a search text against song titles, artist names and album names.
//!
//! Every word of the text has to start some word of the item, in any of its
//! fields. When that finds too little, [`TextSearch::widened`] adds the
//! library's own words that contain a search word or differ from it by a typo.
//! The caller runs the same query again with those, so filters, sorting and
//! library access apply to them too.

use super::{is_postgres, parse_search_tokens, query_all_for_backend, Value};
use crate::db::Database;
use sea_orm::{ConnectionTrait, FromQueryResult, Statement, TransactionTrait};
use std::collections::HashSet;
use strsim::osa_distance;
use tokio::sync::OnceCell;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

/// Similar words are only looked up for the first words of a long text.
const MAX_WIDENED_WORDS: usize = 8;
const MAX_CONTAINING: usize = 50;
const MAX_TYPOS: usize = 20;
/// Extra rows to rank when adding similar matches to a page.
pub(super) const SIMILAR_CANDIDATES: i64 = 200;

// The indexed expressions of migrations/postgres/030_fuzzy_search.sql.
const PG_ARTIST_TEXT: &str = "search_text(name || ' ' || COALESCE(sort_name, ''))";
const PG_ALBUM_TEXT: &str = "search_text(name)";
const PG_SONG_TEXT: &str = "search_text(title)";

#[derive(Clone, Copy)]
pub(super) enum Target {
    Song,
    Album,
    Artist,
}

/// One search word and the library words accepted in its place.
struct Word {
    prefix: String,
    or: Vec<String>,
}

/// What an item has to contain: every word, or one of its replacements.
pub(super) struct TextMatch(Vec<Word>);

/// The library's words around one search word, closest first.
struct Containing {
    /// The library has a word that starts with the search word.
    known: bool,
    words: Vec<String>,
}

/// A search text split into words. Reuse one for all result types of a
/// request: it looks up similar words once, and only when they are needed.
pub struct TextSearch {
    words: Vec<String>,
    containing: OnceCell<Vec<Containing>>,
    typos: OnceCell<Vec<Vec<String>>>,
}

impl TextSearch {
    /// `None` when the text has no words, as for `*`.
    pub async fn new(database: &Database, text: &str) -> crate::error::Result<Option<Self>> {
        let mut words = parse_search_tokens(text);
        if words.is_empty() {
            return Ok(None);
        }
        if is_postgres(database) {
            #[derive(FromQueryResult)]
            struct Row {
                text: String,
            }
            let rows = query_all_for_backend::<Row>(
                database,
                "SELECT search_text($1) AS text",
                vec![Value::from(text)],
            )
            .await?;
            words = rows
                .iter()
                .flat_map(|row| parse_search_tokens(&row.text))
                .collect();
        }
        Ok((!words.is_empty()).then(|| Self {
            words,
            containing: OnceCell::new(),
            typos: OnceCell::new(),
        }))
    }

    /// Match the words as typed.
    pub(super) fn exact(&self) -> TextMatch {
        TextMatch(
            self.words
                .iter()
                .map(|word| Word {
                    prefix: word.clone(),
                    or: Vec::new(),
                })
                .collect(),
        )
    }

    /// Match similar words as well; `None` when there are none to add. Words
    /// the library knows aren't treated as typos, unless several of them
    /// together matched nothing ("jon lennon").
    pub(super) async fn widened(
        &self,
        database: &Database,
        matched_nothing: bool,
    ) -> crate::error::Result<Option<TextMatch>> {
        let looked_up = &self.words[..self.words.len().min(MAX_WIDENED_WORDS)];
        let containing = self
            .containing
            .get_or_try_init(|| async {
                let library = library_words(database, looked_up, Lookup::Containing).await?;
                Ok::<_, crate::error::Error>(
                    looked_up
                        .iter()
                        .map(|word| pick_containing(word, &library))
                        .collect(),
                )
            })
            .await?;
        let mut widened = self.exact();
        for (word, containing) in widened.0.iter_mut().zip(containing) {
            word.or.extend_from_slice(&containing.words);
        }

        // The typo lookup is the slow one, so only do it when it counts.
        let all_typos = matched_nothing && self.words.len() > 1;
        let misspelled = |(word, containing): (&String, &Containing)| {
            allowed_typos(word) > 0 && (all_typos || !containing.known)
        };
        if looked_up.iter().zip(containing).any(misspelled) {
            let typos = self
                .typos
                .get_or_try_init(|| async {
                    let library = library_words(database, looked_up, Lookup::Typos).await?;
                    Ok::<_, crate::error::Error>(
                        looked_up
                            .iter()
                            .map(|word| pick_typos(word, &library))
                            .collect(),
                    )
                })
                .await?;
            for (index, typos) in typos.iter().enumerate() {
                if misspelled((&looked_up[index], &containing[index])) {
                    widened.0[index].or.extend_from_slice(typos);
                }
            }
        }
        Ok(widened
            .0
            .iter()
            .any(|word| !word.or.is_empty())
            .then_some(widened))
    }

    /// Append the candidates that `items` lacks, closest to the text first,
    /// until there are `limit`. Equally close ones keep their order.
    pub(super) fn append_closest<T>(
        &self,
        items: &mut Vec<T>,
        candidates: Vec<T>,
        limit: i64,
        id: impl Fn(&T) -> &str,
        text: impl Fn(&T) -> String,
    ) {
        let present: HashSet<String> = items.iter().map(|item| id(item).to_owned()).collect();
        let mut scored: Vec<(f64, T)> = candidates
            .into_iter()
            .filter(|item| !present.contains(id(item)))
            .map(|item| (self.closeness(&text(&item)), item))
            .collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        let room = (limit.max(0) as usize).saturating_sub(items.len());
        items.extend(scored.into_iter().take(room).map(|(_, item)| item));
    }

    /// How well the text's words match, from 0 to 1.
    fn closeness(&self, text: &str) -> f64 {
        let candidates: Vec<String> = parse_search_tokens(&fold(text));
        let total: f64 = self
            .words
            .iter()
            .map(|word| {
                let word = fold(word);
                candidates
                    .iter()
                    .map(|candidate| {
                        if candidate.starts_with(&word) {
                            1.0
                        } else if candidate.contains(&word) {
                            containing_similarity(&word, candidate)
                        } else {
                            typo_similarity(&word, candidate).unwrap_or(0.0)
                        }
                    })
                    .fold(0.0, f64::max)
            })
            .sum();
        total / self.words.len() as f64
    }
}

impl TextMatch {
    /// The FTS5 expression. SQLite's index covers all fields of an item.
    pub(super) fn fts5(&self) -> String {
        self.0
            .iter()
            .map(|word| {
                let mut terms = vec![format!("\"{}\"*", word.prefix)];
                terms.extend(word.or.iter().map(|other| format!("\"{other}\"")));
                format!("({})", terms.join(" OR "))
            })
            .collect::<Vec<_>>()
            .join(" AND ")
    }

    /// Append the PostgreSQL condition on `id_column`. Each word may match
    /// another field, so each gets its own set of ids from the text indexes.
    pub(super) fn push_postgres(
        &self,
        sql: &mut String,
        binds: &mut Vec<Value>,
        target: Target,
        id_column: &str,
    ) {
        for word in &self.0 {
            let mut terms = vec![format!("{}:*", word.prefix)];
            terms.extend(word.or.iter().cloned());
            binds.push(Value::from(terms.join(" | ")));
            let n = binds.len();
            let ids = |table: &str, text: &str| {
                format!(
                    "SELECT id FROM {table} \
                     WHERE to_tsvector('simple', {text}) @@ to_tsquery('simple', ${n})"
                )
            };
            let artists = ids("artists", PG_ARTIST_TEXT);
            let albums = ids("albums", PG_ALBUM_TEXT);
            let matching = match target {
                Target::Artist => artists,
                Target::Album => format!(
                    "{albums} UNION ALL SELECT id FROM albums WHERE artist_id IN ({artists})"
                ),
                Target::Song => format!(
                    "{} UNION ALL SELECT id FROM songs WHERE artist_id IN ({artists}) \
                     UNION ALL SELECT id FROM songs WHERE album_id IN ({albums})",
                    ids("songs", PG_SONG_TEXT)
                ),
            };
            sql.push_str(&format!(" AND {id_column} IN ({matching})"));
        }
    }
}

/// Lowercase without diacritics.
fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .collect()
}

/// Whether to look for library words that contain `word`. Two letters are in
/// too many of them, but languages written without spaces need it.
fn matches_inside(word: &str) -> bool {
    word.chars().count() >= 3 || !word.is_ascii()
}

fn allowed_typos(word: &str) -> usize {
    if word.chars().any(char::is_numeric) {
        return 0; // 1987 isn't a typo of 1988.
    }
    match word.chars().count() {
        0..=3 => 0,
        4..=6 => 1,
        _ => 2,
    }
}

fn containing_similarity(word: &str, candidate: &str) -> f64 {
    0.8 + 0.2 * word.len() as f64 / candidate.len().max(1) as f64
}

/// Similarity from 0 to 1 when `candidate`, or the start of it while the user
/// is still typing, differs from `word` by few enough typos. Swapped
/// neighbours count as one.
fn typo_similarity(word: &str, candidate: &str) -> Option<f64> {
    let allowed = allowed_typos(word);
    if allowed == 0 {
        return None;
    }
    let length = word.chars().count();
    let similarity = |typos: usize| 1.0 - typos as f64 / length as f64;
    let candidate_length = candidate.chars().count();
    if candidate_length.abs_diff(length) <= allowed {
        let typos = osa_distance(word, candidate);
        if typos <= allowed {
            return Some(similarity(typos));
        }
    }
    let unfinished = length >= 5
        && candidate_length > length
        && (length..=length + 1).any(|end| {
            let start: String = candidate.chars().take(end).collect();
            osa_distance(word, &start) <= 1
        });
    unfinished.then(|| 0.9 * similarity(1))
}

fn closest(mut words: Vec<(f64, &str)>, limit: usize) -> Vec<String> {
    words.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(b.1)));
    words.truncate(limit);
    words.into_iter().map(|(_, word)| word.to_owned()).collect()
}

fn pick_containing(word: &str, library: &[LibraryWord]) -> Containing {
    let word = fold(word);
    let mut known = false;
    let mut words = Vec::new();
    for LibraryWord { folded, original } in library {
        if folded.starts_with(&word) {
            known = true;
        } else if matches_inside(&word) && folded.contains(&word) {
            words.push((containing_similarity(&word, folded), original.as_str()));
        }
    }
    Containing {
        known,
        words: closest(words, MAX_CONTAINING),
    }
}

fn pick_typos(word: &str, library: &[LibraryWord]) -> Vec<String> {
    let word = fold(word);
    let typos = library
        .iter()
        .filter(|candidate| !candidate.folded.contains(&word))
        .filter_map(|candidate| {
            let similarity = typo_similarity(&word, &candidate.folded)?;
            Some((similarity, candidate.original.as_str()))
        })
        .collect();
    closest(typos, MAX_TYPOS)
}

struct LibraryWord {
    folded: String,
    original: String,
}

#[derive(Clone, Copy, PartialEq)]
enum Lookup {
    Containing,
    Typos,
}

/// The library's words that may match `words`, for `pick_*` to choose from.
async fn library_words(
    database: &Database,
    words: &[String],
    lookup: Lookup,
) -> crate::error::Result<Vec<LibraryWord>> {
    let texts = if is_postgres(database) {
        postgres_words(database, words, lookup).await?
    } else {
        #[derive(FromQueryResult)]
        struct Row {
            term: String,
        }
        query_all_for_backend::<Row>(
            database,
            "SELECT term FROM songs_words UNION SELECT term FROM albums_words \
             UNION SELECT term FROM artists_words",
            vec![],
        )
        .await?
        .into_iter()
        .map(|row| row.term)
        .collect()
    };
    let unique: HashSet<String> = texts
        .iter()
        .flat_map(|text| parse_search_tokens(text))
        .collect();
    Ok(unique
        .into_iter()
        .map(|original| LibraryWord {
            folded: fold(&original),
            original,
        })
        .collect())
}

/// Words from names that the trigram indexes find for any of `words`.
async fn postgres_words(
    database: &Database,
    words: &[String],
    lookup: Lookup,
) -> crate::error::Result<Vec<String>> {
    let words: Vec<&String> = words
        .iter()
        .filter(|word| match lookup {
            Lookup::Containing => matches_inside(word),
            Lookup::Typos => allowed_typos(word) > 0,
        })
        .collect();
    if words.is_empty() {
        return Ok(vec![]);
    }
    let condition = |text: &str| {
        (1..=words.len())
            .map(|n| match lookup {
                Lookup::Containing => format!("{text} LIKE '%' || ${n} || '%'"),
                Lookup::Typos => format!("${n} <% {text}"),
            })
            .collect::<Vec<_>>()
            .join(" OR ")
    };
    let names = [
        ("artists", PG_ARTIST_TEXT),
        ("albums", PG_ALBUM_TEXT),
        ("songs", PG_SONG_TEXT),
    ]
    .map(|(table, text)| {
        format!(
            "SELECT {text} AS text FROM {table} WHERE {}",
            condition(text)
        )
    })
    .join(" UNION ALL ");
    let sql = format!(
        "SELECT DISTINCT word FROM ({names}) names, regexp_split_to_table(text, '\\s+') word"
    );

    #[derive(FromQueryResult)]
    struct Row {
        word: String,
    }
    let backend = database.sea_backend();
    let transaction = database.conn().begin().await?;
    if lookup == Lookup::Typos {
        // One typo leaves a short word few trigrams in common with the right one.
        let short = words.iter().any(|word| allowed_typos(word) == 1);
        let threshold = if short { "0.2" } else { "0.3" };
        transaction
            .execute_raw(Statement::from_sql_and_values(
                backend,
                "SELECT set_config('pg_trgm.word_similarity_threshold', $1, true)",
                [threshold.into()],
            ))
            .await?;
    }
    let binds = words.iter().map(|word| Value::from(word.as_str()));
    let rows = Row::find_by_statement(Statement::from_sql_and_values(backend, sql, binds))
        .all(&transaction)
        .await?;
    transaction.commit().await?;
    Ok(rows.into_iter().map(|row| row.word).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library(words: &[&str]) -> Vec<LibraryWord> {
        words
            .iter()
            .map(|word| LibraryWord {
                folded: fold(word),
                original: word.to_string(),
            })
            .collect()
    }

    fn typos(word: &str, words: &[&str]) -> Vec<String> {
        pick_typos(word, &library(words))
    }

    fn containing(word: &str, words: &[&str]) -> Containing {
        pick_containing(word, &library(words))
    }

    #[test]
    fn finds_words_despite_typos() {
        for (typed, word) in [
            ("nirvanna", "nirvana"),   // extra letter
            ("metalica", "metallica"), // missing letter
            ("bjrok", "björk"),        // swapped letters and an accent
            ("beetels", "beatles"),    // two typos in a longer word
            ("beehto", "beethoven"),   // still typing
        ] {
            assert!(!containing(typed, &[word]).known, "{typed}");
            assert_eq!(typos(typed, &[word, "unrelated"]), [word], "{typed}");
        }
    }

    #[test]
    fn closest_words_come_first() {
        let found = typos("nirvanna", &["nirvanaz", "nirvana"]);
        assert_eq!(found, ["nirvana", "nirvanaz"]);
        let found = containing("ong", &["everlong", "song", "one"]);
        assert_eq!(found.words, ["song", "everlong"]);
    }

    #[test]
    fn short_words_and_numbers_allow_few_typos() {
        for (typed, word) in [
            ("cat", "car"),
            ("1987", "1988"),
            ("help", "hulk"),
            ("lennon", "lejon"),
            ("bjrok", "broken"),
        ] {
            assert!(typos(typed, &[word]).is_empty(), "{typed}");
        }
        assert!(containing("at", &["cat"]).words.is_empty());
        assert_eq!(containing("日本", &["東日本"]).words, ["東日本"]);
    }

    #[test]
    fn a_started_word_is_known() {
        assert!(containing("beat", &["beatles"]).known);
        assert!(containing("björ", &["bjork"]).known);
    }

    #[test]
    fn expressions_accept_replacements_for_each_word() {
        let text = TextMatch(vec![
            Word {
                prefix: "help".into(),
                or: vec![],
            },
            Word {
                prefix: "beetels".into(),
                or: vec!["beatles".into()],
            },
        ]);
        assert_eq!(text.fts5(), r#"("help"*) AND ("beetels"* OR "beatles")"#);
        let (mut sql, mut binds) = (String::new(), vec![]);
        text.push_postgres(&mut sql, &mut binds, Target::Artist, "a.id");
        assert_eq!(
            binds,
            [Value::from("help:*"), Value::from("beetels:* | beatles")]
        );
        assert_eq!(sql.matches(" AND a.id IN (").count(), 2);
    }
}
