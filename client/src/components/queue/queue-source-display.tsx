import { Link } from "react-router-dom";
import { useAtomValue } from "jotai";
import { getQueueSourceHref } from "@/lib/utils/source-links";
import {
  isQueueOperationPendingAtom,
  serverQueueStateAtom,
} from "@/lib/store/server-queue";
import {
  AudioLines,
  ListMusic,
  Loader2,
  Disc3,
  Radio,
  User,
  Music2,
  Search,
  Heart,
  History,
  Library,
} from "lucide-react";
function QueueSourceIcon({
  type,
  className,
}: {
  type: string;
  className?: string;
}) {
  switch (type) {
    case "library":
      return <Library className={className} />;
    case "album":
      return <Disc3 className={className} />;
    case "artist":
      return <User className={className} />;
    case "playlist":
      return <ListMusic className={className} />;
    case "artistRadio":
    case "albumRadio":
    case "dailyRadio":
    case "songRadio":
      return <Radio className={className} />;
    case "genre":
      return <Music2 className={className} />;
    case "search":
      return <Search className={className} />;
    case "favorites":
      return <Heart className={className} />;
    case "history":
      return <History className={className} />;
    case "similarTracks":
      return <AudioLines className={className} />;
    default:
      return <ListMusic className={className} />;
  }
}

export function QueueSourceDisplay({
  onNavigate,
}: {
  onNavigate?: () => void;
}) {
  const state = useAtomValue(serverQueueStateAtom);
  const pending = useAtomValue(isQueueOperationPendingAtom);
  if (!state?.totalCount) return null;
  const source = state.source?.type === "other" ? null : state.source;
  const href = source && getQueueSourceHref(source);
  const label = source && (
    <>
      <QueueSourceIcon type={source.type} className="size-3.5 shrink-0" />
      <span className="truncate">
        Playing from{" "}
        {source.name || (source.type === "library" ? "Library" : "Queue")}
      </span>
    </>
  );
  return (
    <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
      {href ? (
        <Link
          to={href}
          onClick={onNavigate}
          className="flex min-w-0 items-center gap-2 hover:text-foreground"
        >
          {label}
        </Link>
      ) : (
        label
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1 tabular-nums">
        {pending && <Loader2 className="size-3 animate-spin" />}
        {state.totalCount} track{state.totalCount === 1 ? "" : "s"}
      </span>
    </div>
  );
}
