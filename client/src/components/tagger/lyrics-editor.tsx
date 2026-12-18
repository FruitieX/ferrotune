import { useEffect, useState } from "react";
import { AudioLines } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog";
import { getClient } from "@/lib/api/client";
import type { LyricsResponse, LyricsSource } from "@/lib/api/generated";

interface Props {
  songId?: string;
  title: string;
  value: string;
  onApply: (text: string) => void;
}

export function LyricsEditor(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <AudioLines />
          Edit lyrics
        </Button>
      </DialogTrigger>
      {open && <Editor {...props} close={() => setOpen(false)} />}
    </Dialog>
  );
}

function Editor({
  songId,
  title,
  value,
  onApply,
  close,
}: Props & { close: () => void }) {
  const [text, setText] = useState(value);
  const [local, setLocal] = useState<LyricsResponse>();
  const [failed, setFailed] = useState(false);
  const [remote, setRemote] = useState<LyricsSource[]>([]);
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<LyricsSource>();
  useEffect(() => {
    if (!songId) return;
    let active = true;
    getClient()!
      .getLyrics(songId)
      .then(
        (result) => {
          if (active) setLocal(result);
        },
        () => {
          if (active) setFailed(true);
        },
      );
    return () => {
      active = false;
    };
  }, [songId]);
  const metadata = local?.lookup;
  async function lookup() {
    if (!songId || !metadata || !consent || busy) return;
    setBusy(true);
    setConsent(false);
    setStatus("");
    setPreview(undefined);
    setRemote([]);
    try {
      const { sources } = await getClient()!.lookupLyrics(songId, metadata);
      setRemote(sources);
      setStatus(
        sources.length
          ? "Choose a result to preview it."
          : "No lyrics found on LRCLIB.",
      );
    } catch {
      setStatus(
        "Lookup failed. Reopen the editor to review track details and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  const sources = [...(local?.sources ?? []), ...remote];
  const oversized = new TextEncoder().encode(text).length > 256 * 1024;
  return (
    <DialogContent
      className="sm:max-w-2xl max-h-[90dvh] overflow-y-auto"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <DialogHeader>
        <DialogTitle>Lyrics</DialogTitle>
        <DialogDescription>
          {title} · Choose Apply lyrics, then Save changes in the tagger to
          write the embedded tag. Separate LRC and TXT files stay untouched.
        </DialogDescription>
      </DialogHeader>
      {songId && !local && (
        <p role="status" className="text-sm">
          {failed
            ? "Couldn’t read local lyrics. You can still edit the tag."
            : "Checking local lyrics…"}
        </p>
      )}
      {songId && local?.sources.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No embedded lyrics or matching LRC or TXT files found.
        </p>
      )}
      {metadata && (
        <details className="rounded-md border p-3 text-sm">
          <summary className="cursor-pointer">Look up lyrics on LRCLIB</summary>
          <p className="mt-2 text-muted-foreground">
            LRCLIB will see the server’s IP address and these library details.
          </p>
          <dl className="my-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 break-words">
            <dt>Artist</dt>
            <dd>{metadata.artist}</dd>
            <dt>Title</dt>
            <dd>{metadata.title}</dd>
            <dt>Album</dt>
            <dd>{metadata.album || "(no album)"}</dd>
            <dt>Duration</dt>
            <dd>{metadata.duration} seconds</dd>
          </dl>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(e) => setConsent(e.target.checked)}
            />
            Share these details once
          </label>
          <Button
            size="sm"
            className="mt-2"
            disabled={!consent || busy}
            onClick={lookup}
          >
            {busy ? "Looking up…" : "Search LRCLIB"}
          </Button>
          <p role="status">{status}</p>
        </details>
      )}
      {sources.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Preview
          {sources.map((s, i) => (
            <Button
              key={i}
              size="sm"
              variant="outline"
              aria-pressed={preview === s}
              onClick={() => setPreview(s)}
            >
              {s.source === "embedded" ? "Embedded" : s.source.toUpperCase()} ·{" "}
              {s.lines.length ? "Timed" : "Plain"}
            </Button>
          ))}
        </div>
      )}
      {preview && (
        <div className="space-y-2">
          <pre className="p-3 text-sm bg-muted rounded-md max-h-36 overflow-auto whitespace-pre-wrap break-words">
            {preview.text}
          </pre>
          <Button
            size="sm"
            onClick={() => {
              setText(preview.text);
              setPreview(undefined);
            }}
          >
            Use in editor
          </Button>
        </div>
      )}
      <label className="text-sm font-medium">
        Embedded lyrics
        <Textarea
          className="mt-2 min-h-52 font-mono resize-y"
          value={text}
          placeholder="Paste plain text or timestamped LRC"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {oversized && <p role="alert">Lyrics must be 256 KiB or smaller.</p>}
      {value && !text.trim() && (
        <p role="status">Saving this change removes the embedded lyrics tag.</p>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={oversized || text === value}
          onClick={() => {
            onApply(text.trim() ? text : "");
            close();
          }}
        >
          Apply lyrics
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
