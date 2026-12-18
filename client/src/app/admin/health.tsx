import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue, useSetAtom } from "jotai";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMarkForEditing } from "@/components/browse/song-context-menu";
import { useCurrentUser } from "@/lib/hooks/use-current-user";
import { useAuth } from "@/lib/hooks/use-auth";
import { accountKey, serverConnectionAtom } from "@/lib/store/auth";
import {
  scanDialogOpenAtom,
  scanFolderIdAtom,
  scanFolderNameAtom,
} from "@/lib/store/scan";
import { getClient } from "@/lib/api/client";
import type { LibraryIssue } from "@/lib/api/generated/LibraryIssue";
import { getPlaylistDetailsHref } from "@/lib/utils/source-links";

const checks = [
  [
    "metadata",
    "Missing metadata",
    "Review missing titles, artists, albums, years and genres.",
  ],
  [
    "artwork",
    "Missing artwork",
    "These songs have neither a track nor an album cover.",
  ],
  [
    "duplicates",
    "Duplicate recordings",
    "Review matching file hashes or artist, title and duration. Different editions may be intentional.",
  ],
  [
    "albums",
    "Incomplete albums",
    "First gap in the track or disc sequence of each album. Missing final tracks cannot be inferred.",
  ],
  [
    "playlists",
    "Broken playlists",
    "Unavailable entries in your own playlists. Open a playlist to match or remove an entry.",
  ],
  [
    "analysis",
    "Missing analysis",
    "Open the scanner for the affected library and select the missing analysis.",
  ],
  [
    "spelling",
    "Artist spelling",
    "Names that differ only by case, punctuation or spacing. Check before merging spellings.",
  ],
  [
    "numbering",
    "Track numbering",
    "Review invalid numbers and repeated numbers on the same disc.",
  ],
  [
    "decode",
    "Decode errors",
    "Check file permissions or replace damaged audio, then rescan.",
  ],
  [
    "orphans",
    "Orphan files",
    "Review unindexed audio and missing files. Restore missing files before rescanning.",
  ],
];
function Edit({ id }: { id: string }) {
  const edit = useMarkForEditing({ id }, true);
  return (
    <Button size="sm" variant="outline" onClick={() => void edit()}>
      Edit in Tagger
    </Button>
  );
}

function Repair({ issue }: { issue: LibraryIssue }) {
  const folder = useSetAtom(scanFolderIdAtom);
  const name = useSetAtom(scanFolderNameAtom);
  const open = useSetAtom(scanDialogOpenAtom);
  if (issue.playlistId)
    return (
      <Button asChild size="sm">
        <Link
          to={
            getPlaylistDetailsHref("playlist", issue.playlistId) +
            "&filter=" +
            encodeURIComponent(issue.path ?? "")
          }
        >
          Repair playlist
        </Link>
      </Button>
    );
  return (
    <div className="flex flex-wrap gap-2">
      {issue.albumId && (
        <Button asChild size="sm" variant="outline">
          <Link
            to={
              "/library/albums/details?id=" + encodeURIComponent(issue.albumId)
            }
          >
            View album
          </Link>
        </Button>
      )}
      {issue.songId && issue.kind !== "analysis" && <Edit id={issue.songId} />}
      {["analysis", "orphans", "decode", "albums"].includes(issue.kind) && (
        <Button
          size="sm"
          onClick={() => {
            folder(issue.folderId);
            name(issue.folder);
            open(true);
          }}
        >
          Scan {issue.folder}
        </Button>
      )}
    </div>
  );
}

export default function LibraryHealthPage() {
  const { isLoading } = useAuth();
  return isLoading ? <p className="p-6">Connecting…</p> : <Dashboard />;
}

function Dashboard() {
  const { isAdmin, isLoading, user, error } = useCurrentUser();
  const connection = useAtomValue(serverConnectionAtom);
  const account = connection ? accountKey(connection) : null;
  const catalog = useQuery({
    queryKey: ["library-health", account],
    queryFn: () => getClient()!.libraryHealth(),
    enabled: isAdmin && !!account,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const files = useQuery({
    queryKey: ["library-files", account],
    queryFn: () => getClient()!.libraryHealth(true),
    enabled: false,
    retry: false,
  });
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(0);
  const [kind, label, hint] =
    checks.find(([id]) => id === params.get("issue")) ?? checks[0];
  const filter = params.get("q") ?? "";
  const groups = (() => {
    const map = new Map<string, LibraryIssue[]>();
    for (const items of [catalog.data, files.data])
      for (const item of items ?? []) {
        const group = map.get(item.kind) ?? [];
        group.push(item);
        map.set(item.kind, group);
      }
    return map;
  })();
  const matches = (groups.get(kind) ?? []).filter((i) =>
    [i.title, i.detail, i.folder, i.path]
      .join(" ")
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  if (error)
    return (
      <p role="alert" className="p-6">
        Could not verify access.{" "}
        <Link className="underline" to="/admin">
          Return to administration
        </Link>
      </p>
    );
  if (isLoading || !user) return <p className="p-6">Loading account…</p>;
  if (!isAdmin) return <Navigate to="/settings" replace />;
  const disk = (id: string) => id === "decode" || id === "orphans";
  const report = disk(kind) ? files : catalog;
  const start = Math.min(
    page * 30,
    Math.max(0, Math.floor((matches.length - 1) / 30) * 30),
  );
  return (
    <main className="mx-auto max-w-6xl space-y-5 p-4 pb-24 lg:p-6">
      <Link className="text-sm underline" to="/admin">
        Administration
      </Link>
      <div className="flex flex-wrap justify-between gap-3">
        <h1 className="text-2xl font-bold">Library Health</h1>
        <Button
          variant="outline"
          disabled={catalog.isFetching}
          onClick={() => void catalog.refetch()}
        >
          {catalog.isFetching ? "Refreshing…" : "Refresh catalog"}
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
        <p className="max-w-xl text-sm text-muted-foreground">
          File checks read each accessible library and try decoding the
          beginning of every audio file. This can take a while. No files are
          changed.
        </p>
        <Button
          disabled={files.isFetching}
          onClick={() => void files.refetch()}
        >
          {files.isFetching
            ? "Checking files…"
            : files.data
              ? "Check files again"
              : "Check files"}
        </Button>
      </div>
      {[catalog, files].map(
        (query, i) =>
          query.isError && (
            <p key={i} role="alert">
              {i
                ? "File check failed. Retry with Check files."
                : "Catalog unavailable. Try Refresh catalog."}
            </p>
          ),
      )}
      <nav
        aria-label="Health checks"
        className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5"
      >
        {checks.map(([id, text]) => (
          <Link
            key={id}
            to={"?issue=" + id}
            onClick={() => setPage(0)}
            aria-current={kind === id ? "page" : undefined}
            className="rounded-xl border p-3 hover:bg-muted aria-[current]:border-primary aria-[current]:bg-primary/10"
          >
            <div className="text-sm">{text}</div>
            <div className="mt-1 font-semibold tabular-nums">
              {(disk(id) ? files : catalog).data
                ? (groups.get(id)?.length ?? 0).toLocaleString()
                : disk(id)
                  ? "Unchecked"
                  : "—"}
            </div>
          </Link>
        ))}
      </nav>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{label}</h2>
        <p className="text-sm text-muted-foreground">{hint}</p>
        {report.data ? (
          <>
            <Input
              aria-label="Filter findings"
              placeholder="Filter by name, problem or path"
              value={filter}
              onChange={(e) => {
                setPage(0);
                setParams(
                  { issue: kind, q: e.target.value },
                  { replace: true, state: { preventScrollReset: true } },
                );
              }}
            />
            {matches.length === 0 ? (
              <p role="status">
                {filter ? "No matching findings." : "No issues found."}
              </p>
            ) : (
              <>
                <div className="flex items-center gap-3 text-sm">
                  <span>
                    {start + 1}–{Math.min(start + 30, matches.length)} of{" "}
                    {matches.length}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!start}
                    onClick={() => setPage(start / 30 - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={start + 30 >= matches.length}
                    onClick={() => setPage(start / 30 + 1)}
                  >
                    Next
                  </Button>
                </div>
                <ul className="divide-y">
                  {matches.slice(start, start + 30).map((item, i) => (
                    <li
                      className="flex flex-wrap items-center justify-between gap-3 py-4"
                      key={start + i}
                    >
                      <div className="min-w-0 flex-1 basis-64 break-words">
                        <h3 className="font-medium">{item.title}</h3>
                        <p className="text-sm">{item.detail}</p>
                        <p className="text-xs text-muted-foreground">
                          {item.path}
                        </p>
                      </div>
                      <Repair issue={item} />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        ) : (
          <p role="status">
            {report.isFetching
              ? "Checking…"
              : disk(kind)
                ? "Choose Check files to run this check."
                : "Waiting for catalog."}
          </p>
        )}
      </section>
    </main>
  );
}
