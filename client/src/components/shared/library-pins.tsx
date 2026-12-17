import { Link } from "react-router-dom";
import { useAtom, useAtomValue } from "jotai";
import { Disc, ListMusic, Mic, Pin, PinOff, Sparkles } from "lucide-react";
import { atomWithServerStorage } from "@/lib/store/server-storage";
import { getQueueSourceHref } from "@/lib/utils/source-links";
import type { MenuComponents } from "./media-menu-items";

const icons = {
  album: Disc,
  artist: Mic,
  playlist: ListMusic,
  smartPlaylist: Sparkles,
};
type LibraryPin = { type: keyof typeof icons; id: string; name: string };
const pinsAtom = atomWithServerStorage<LibraryPin[]>("library-pins-v1", []);

function usePin(pin: LibraryPin) {
  const [pins, setPins] = useAtom(pinsAtom);
  const matches = (entry: LibraryPin) =>
    entry.type === pin.type && entry.id === pin.id;
  const pinned = pins.some(matches);
  return {
    pinned,
    toggle: () =>
      setPins((current) =>
        current.some(matches)
          ? current.filter((entry) => !matches(entry))
          : [pin, ...current],
      ),
  };
}

export function PinMenuItem({
  Item,
  pin,
}: Pick<MenuComponents, "Item"> & { pin: LibraryPin }) {
  const { pinned, toggle } = usePin(pin);
  const Icon = pinned ? PinOff : Pin;
  return (
    <Item onClick={toggle}>
      <Icon className="size-4 mr-2" />
      {pinned ? "Unpin from Home" : "Pin to Home"}
    </Item>
  );
}

function PinnedLink({ pin }: { pin: LibraryPin }) {
  const { toggle } = usePin(pin);
  const Icon = icons[pin.type];
  const href = getQueueSourceHref(pin);
  if (!href || !Icon) return null;
  return (
    <div className="flex items-center rounded-lg border bg-card">
      <Link
        to={href}
        data-media-primary
        className="flex min-w-0 flex-1 items-center gap-2 p-3 hover:underline"
      >
        <Icon className="size-4 text-primary shrink-0" />
        <span className="truncate">{pin.name}</span>
      </Link>
      <button
        className="p-3 text-muted-foreground hover:text-foreground"
        aria-label={`Unpin ${pin.name} from Home`}
        onClick={toggle}
      >
        <PinOff className="size-4" />
      </button>
    </div>
  );
}

export function LibraryPins() {
  const pins = useAtomValue(pinsAtom);
  if (!pins.length) return null;
  return (
    <section aria-label="Pinned" className="px-3 sm:px-4 lg:px-6 space-y-2">
      <h2 className="text-xl font-semibold">Pinned</h2>
      <div
        data-media-list="grid"
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
      >
        {pins.map((pin) => (
          <PinnedLink key={pin.type + ":" + pin.id} pin={pin} />
        ))}
      </div>
    </section>
  );
}
