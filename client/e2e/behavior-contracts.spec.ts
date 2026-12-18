import { test, expect } from "@playwright/test";
import {
  editorConditions,
  apiConditions,
} from "../src/lib/utils/smart-playlist-rules";
import cases from "../../tests/fixtures/behavior/contracts.json";
import { skipNext } from "../src/lib/queue/skip-next";
import { isRecentlyLiked } from "../src/lib/utils/like-window";
import { listeningReport } from "../src/lib/audio/listening-report";
import { defaultSortDirection } from "../src/lib/sorting";
import {
  DEFAULT_SONG_FIELDS,
  OPERATORS,
} from "../src/components/common/advanced-filter-builder";

test("shared skip, shuffle and repeat rules", () => {
  for (const row of cases.skipNext) {
    const result = skipNext(row.current, row.total, row.repeat, row.shuffle);
    expect(result).toEqual(
      row.next === null ? null : { index: row.next, reshuffle: row.reshuffle },
    );
  }
});

test("shared like undo boundary and listening thresholds", () => {
  for (const row of cases.likes) {
    expect(
      isRecentlyLiked(new Date(1000).toISOString(), 1000 + row.ageMs),
    ).toBe(row.undo);
  }
  for (const row of cases.listening) {
    const result = listeningReport(
      {
        songId: "played",
        startedAt: 1000,
        listenedSeconds: row.elapsedMs / 1000,
      },
      row.skipped,
    );
    expect(result).toEqual(
      row.seconds === null
        ? null
        : {
            songId: "played",
            startedAt: 1000,
            durationSeconds: row.seconds,
            skipped: row.skipped,
          },
    );
  }
});

test("shared menu defaults and smart playlist operators", () => {
  for (const row of cases.sorts)
    expect(defaultSortDirection(row.field)).toBe(row.direction);
  let id = 0;
  const draft = editorConditions(cases.rules, () => String(++id));
  expect(apiConditions(draft)).toEqual(cases.rules);
  for (const rule of cases.rules) {
    const field = DEFAULT_SONG_FIELDS.find((f) => f.value === rule.field);
    expect(field).toBeDefined();
    expect(OPERATORS[field!.type].map((op) => op.value)).toContain(
      rule.operator,
    );
    if (field!.enumOptions)
      expect(field!.enumOptions.map((option) => option.value)).toContain(
        rule.value,
      );
  }
});
