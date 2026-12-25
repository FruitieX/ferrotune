//! Domain-scoped query surface for the SeaORM migration.
//!
//! Each submodule groups queries that used to live in `src/db/queries.rs`.
//! Callers in `src/api/**` should depend on this module, never on SeaORM
//! entities or raw `DatabaseConnection`s directly \u2014 this keeps the query
//! layer swappable and ensures all queries run through the shared
//! ordering/raw helpers.

#![allow(dead_code)]

pub mod auth_sessions;
pub mod bliss;
pub mod browse;
pub mod config;
pub mod coverart;
pub mod duplicates;
pub mod history;
pub mod history_admin;
pub(crate) mod insights;
pub(crate) mod library_health;
pub mod listening;
pub mod lists;
pub mod matching;
pub mod media;
pub mod music_folders;
pub mod oidc_identities;
pub mod playlist_entries;
pub mod playlists;
pub mod push_devices;
pub mod queue;
pub mod queue_sources;
pub(crate) mod queue_undo;
pub(crate) mod radio;
pub mod recycle_bin;
pub(crate) mod rediscover;
pub mod scanner;
pub mod scrobbles;
pub mod sessions;
pub(crate) mod shuffle;
pub mod song_flags;
pub mod song_likes;
pub mod songs;
pub mod starring;
pub mod stats;
pub mod tagger;
pub mod tagger_session;
pub mod users;
pub mod waveform;

#[cfg(test)]
mod atomicity_tests;
