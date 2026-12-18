use super::{auth::FerrotuneAuthenticatedUser, AppState};
use crate::db::repo::insights::{activity, DaySong};
use crate::error::{Error, FerrotuneApiResult};
use axum::{
    extract::{Query, State},
    Json,
};
use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};
use ts_rs::TS;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Params {
    from: NaiveDate,
    to: NaiveDate,
    compare_from: NaiveDate,
    compare_to: NaiveDate,
}

#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct InsightTotals {
    #[ts(type = "number")]
    pub sessions: i64,
    #[ts(type = "number")]
    pub seconds: i64,
    #[ts(type = "number")]
    pub skips: i64,
    #[ts(type = "number")]
    pub completions: i64,
    pub songs: u32,
    pub discoveries: u32,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct InsightDay {
    pub date: String,
    #[ts(type = "number")]
    pub seconds: i64,
    #[ts(type = "number")]
    pub sessions: i64,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct InsightTrend {
    pub name: String,
    #[ts(type = "number")]
    pub seconds: i64,
    #[ts(type = "number")]
    pub previous: i64,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ListeningInsights {
    pub current: InsightTotals,
    pub comparison: InsightTotals,
    pub calendar: Vec<InsightDay>,
    pub artists: Vec<InsightTrend>,
    pub genres: Vec<InsightTrend>,
}

type Trends = BTreeMap<String, InsightTrend>;

fn top(trends: Trends) -> Vec<InsightTrend> {
    let mut rows: Vec<_> = trends.into_values().collect();
    rows.sort_by_key(|row| std::cmp::Reverse(row.seconds.max(row.previous)));
    rows.truncate(10);
    rows
}

fn summarize(rows: Vec<DaySong>, ranges: [(NaiveDate, NaiveDate); 2]) -> ListeningInsights {
    let mut days = BTreeMap::new();
    let mut artists = Trends::new();
    let mut genres = Trends::new();
    let mut totals = [InsightTotals::default(), InsightTotals::default()];
    let mut seen = [HashSet::new(), HashSet::new()];
    let bounds = ranges.map(|(from, to)| from.to_string()..=to.to_string());
    for row in rows {
        for (i, range) in bounds.iter().enumerate() {
            if !range.contains(&row.day) {
                continue;
            }
            let stats = &mut totals[i];
            stats.sessions += row.sessions;
            stats.seconds += row.seconds;
            stats.skips += row.skips;
            stats.completions += row.completions;
            if seen[i].insert(row.song.clone()) {
                stats.songs += 1;
                stats.discoveries += u32::from(range.contains(&row.first_day));
            }
            if i == 0 {
                let day = days.entry(row.day.clone()).or_insert_with(|| InsightDay {
                    date: row.day.clone(),
                    seconds: 0,
                    sessions: 0,
                });
                day.seconds += row.seconds;
                day.sessions += row.sessions;
            }
            for (map, key, label) in [
                (&mut artists, &row.artist_id, &row.artist),
                (&mut genres, &row.genre, &row.genre),
            ] {
                let trend = map.entry(key.clone()).or_insert_with(|| InsightTrend {
                    name: label.clone(),
                    seconds: 0,
                    previous: 0,
                });
                if i == 0 {
                    trend.seconds += row.seconds;
                } else {
                    trend.previous += row.seconds;
                }
            }
        }
    }
    let [current, comparison] = totals;
    ListeningInsights {
        current,
        comparison,
        calendar: days.into_values().collect(),
        artists: top(artists),
        genres: top(genres),
    }
}

pub async fn get(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<Params>,
) -> FerrotuneApiResult<Json<ListeningInsights>> {
    let ranges = [
        (params.from, params.to),
        (params.compare_from, params.compare_to),
    ];
    if ranges
        .iter()
        .any(|(start, end)| start > end || start.year() < 1 || end.year() > 9999)
    {
        return Err(Error::InvalidRequest("Use ordered dates in years 0001–9999".into()).into());
    }
    let rows = activity(&state.database, user.user_id, ranges).await?;
    Ok(Json(summarize(rows, ranges)))
}
