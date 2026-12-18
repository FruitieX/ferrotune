import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getClient } from "@/lib/api/client";
import type {
  InsightDay,
  InsightTotals,
  InsightTrend,
} from "@/lib/api/generated";
import { formatCount, formatDuration } from "@/lib/utils/format";

type Range = {
  from: string;
  to: string;
  compareFrom: string;
  compareTo: string;
};
const iso = (date: Date) => date.toISOString().slice(0, 10);
function utcDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function defaults(year: number, month: number | null): Range {
  const start = utcDate(year, (month ?? 1) - 1, 1);
  const span = month ? 1 : 12;
  const offset = (months: number, day: number) =>
    iso(utcDate(year, start.getUTCMonth() + months, day));
  return {
    from: iso(start),
    to: offset(span, 0),
    compareFrom: offset(-span, 1),
    compareTo: offset(0, 0),
  };
}

function rate(n: number, d: number) {
  return d ? Math.round((n * 100) / d) + "%" : "—";
}
function metrics(t: InsightTotals) {
  return [
    ["Listening time", formatDuration(t.seconds)],
    ["Sessions", t.sessions.toLocaleString()],
    ["New songs", t.discoveries + " / " + t.songs],
    ["Discovery", rate(t.discoveries, t.songs)],
    ["Skipped", rate(t.skips, t.sessions)],
    ["Completed", rate(t.completions, t.sessions)],
  ];
}

function Trends({ title, rows }: { title: string; rows: InsightTrend[] }) {
  const peak = Math.max(
    1,
    ...rows.map((row) => Math.max(row.seconds, row.previous)),
  );
  return (
    <section className="min-w-0 space-y-3">
      <h3 className="font-semibold">{title}</h3>
      {rows.slice(0, 5).map((row, i) => (
        <div key={i}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="truncate">{row.name}</span>
            <span className="whitespace-nowrap tabular-nums">
              {formatDuration(row.seconds)}{" "}
              <span className="text-muted-foreground">
                vs {formatDuration(row.previous)}
              </span>
            </span>
          </div>
          <div
            className="mt-1 h-1.5 rounded bg-primary"
            style={{ width: (row.seconds / peak) * 100 + "%" }}
          />
          <div
            className="mt-1 h-1 rounded bg-muted-foreground/60"
            style={{ width: (row.previous / peak) * 100 + "%" }}
          />
        </div>
      ))}
    </section>
  );
}

type SelectMonth = (period: { year: number; month: number }) => void;
function Calendar({
  days,
  range,
  selected,
  select,
}: {
  days: InsightDay[];
  range: Range;
  selected: string;
  select: SelectMonth;
}) {
  const [month, setMonth] = useState(
    (days.at(-1)?.date ?? range.from).slice(0, 7),
  );
  const [picked, setPicked] = useState<InsightDay>();
  const first = new Date(month + "-01T00:00:00Z");
  const shift = (n: number) =>
    iso(utcDate(first.getUTCFullYear(), first.getUTCMonth() + n, 1)).slice(
      0,
      7,
    );
  const count = utcDate(
    first.getUTCFullYear(),
    first.getUTCMonth() + 1,
    0,
  ).getUTCDate();
  const byDate = new Map(days.map((day) => [day.date, day]));
  const peak = days.reduce((max, day) => Math.max(max, day.seconds), 1);
  function move(n: number) {
    setMonth(shift(n));
    setPicked(undefined);
  }
  return (
    <section className="max-w-sm">
      <div className="flex justify-between items-center">
        <Button
          variant="ghost"
          size="sm"
          aria-label="Previous calendar month"
          disabled={month <= range.from.slice(0, 7)}
          onClick={() => move(-1)}
        >
          ‹
        </Button>
        <h3 className="font-semibold">
          {first.toLocaleDateString(undefined, {
            timeZone: "UTC",
            month: "long",
            year: "numeric",
          })}
        </h3>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Next calendar month"
          disabled={month >= range.to.slice(0, 7)}
          onClick={() => move(1)}
        >
          ›
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs">
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((day) => (
          <span className="text-muted-foreground" key={day}>
            {day}
          </span>
        ))}
        {Array.from({ length: count }, (_, i) => {
          const date = month + "-" + String(i + 1).padStart(2, "0");
          const day = byDate.get(date);
          return (
            <button
              key={date}
              disabled={!day}
              aria-label={date}
              aria-pressed={picked?.date === date}
              className="aspect-square rounded-md bg-muted disabled:text-muted-foreground aria-pressed:ring-2 ring-primary"
              style={{
                gridColumnStart:
                  i === 0 ? ((first.getUTCDay() + 6) % 7) + 1 : undefined,
                opacity: date < range.from || date > range.to ? 0.25 : 1,
                background: day
                  ? `color-mix(in srgb, var(--primary) ${15 + (50 * day.seconds) / peak}%, var(--card))`
                  : undefined,
              }}
              onClick={() => setPicked(day)}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      {selected !== month && (
        <Button
          variant="link"
          className="px-0"
          onClick={() =>
            select({
              year: first.getUTCFullYear(),
              month: first.getUTCMonth() + 1,
            })
          }
        >
          Review this month’s top songs
        </Button>
      )}
      <p className="text-sm mt-2" aria-live="polite">
        {picked
          ? `${picked.date} · ${formatCount(picked.sessions, "session")} · ${formatDuration(picked.seconds)}`
          : `${formatCount(days.length, "active day")} in range`}
      </p>
    </section>
  );
}

export function Insights({
  year,
  month,
  select,
}: {
  select: SelectMonth;
  year: number;
  month: number | null;
}) {
  const initial = defaults(year, month);
  const [range, setRange] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const valid = draft.from <= draft.to && draft.compareFrom <= draft.compareTo;
  const { data, isError, refetch } = useQuery({
    queryKey: ["listeningInsights", range],
    queryFn: () => {
      const client = getClient();
      if (!client) throw new Error("Not connected");
      return client.getListeningInsights(range);
    },
    staleTime: 60000,
  });
  const comparison = data && metrics(data.comparison);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Listening insights</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <form
          className="flex flex-wrap gap-3 items-end"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) setRange(draft);
          }}
        >
          {(
            [
              ["from", "From"],
              ["to", "Through"],
              ["compareFrom", "Compare from"],
              ["compareTo", "Compare through"],
            ] as const
          ).map(([field, label]) => (
            <label key={field} className="flex min-w-0 flex-col gap-1 text-sm">
              {label}
              <input
                type="date"
                required
                min="0001-01-01"
                max="9999-12-31"
                className="rounded-md border bg-background px-2 py-1.5"
                value={draft[field]}
                onChange={(event) =>
                  setDraft({ ...draft, [field]: event.target.value })
                }
              />
            </label>
          ))}
          <Button type="submit" disabled={!valid}>
            Compare
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setRange(initial);
              setDraft(initial);
            }}
          >
            Reset
          </Button>
        </form>
        {!valid && (
          <p role="alert">End dates must be on or after start dates.</p>
        )}
        <p className="text-sm text-muted-foreground">
          {range.from} – {range.to} vs {range.compareFrom} – {range.compareTo} ·
          UTC
        </p>
        {isError ? (
          <Button variant="outline" onClick={() => refetch()}>
            Retry insights
          </Button>
        ) : data && comparison ? (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
              {metrics(data.current).map(([label, value], index) => (
                <div className="rounded-lg bg-muted/50 p-3" key={label}>
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <div className="text-xl tabular-nums font-semibold">
                    {value}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    vs {comparison[index][1]}
                  </div>
                </div>
              ))}
            </div>
            {!data.current.sessions && (
              <p>No listening sessions in this range. Try different dates.</p>
            )}
            <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
              <Calendar
                key={JSON.stringify(range)}
                days={data.calendar}
                range={range}
                selected={month ? initial.from.slice(0, 7) : ""}
                select={select}
              />
              <Trends title="Artist trends" rows={data.artists} />
              <Trends title="Genre trends" rows={data.genres} />
            </div>
            <p className="text-xs text-muted-foreground">
              Bars compare total listening time. Discovery is the share of
              unique songs first heard in the range. Completion means at least
              90% played without skipping. Comparisons only affect insights.
            </p>
          </>
        ) : (
          <p>Loading insights…</p>
        )}
      </CardContent>
    </Card>
  );
}
