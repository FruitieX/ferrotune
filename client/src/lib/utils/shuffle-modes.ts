import {
  AudioWaveform,
  History,
  Route,
  Shuffle,
  UnfoldHorizontal,
  type LucideIcon,
} from "lucide-react";
import type { ShuffleMode } from "@/lib/api/generated";

interface ShuffleModePresentation {
  mode: ShuffleMode;
  label: string;
  description: string;
  icon: LucideIcon;
}

/** Shuffle modes in menu order. The server does the shuffling (`src/api/shuffle.rs`). */
export const SHUFFLE_MODES: ShuffleModePresentation[] = [
  {
    mode: "random",
    label: "Random",
    description: "Pure chance. Every song is as likely to come next.",
    icon: Shuffle,
  },
  {
    mode: "spread",
    label: "Spread out",
    description: "Keeps songs from the same artist or album apart.",
    icon: UnfoldHorizontal,
  },
  {
    mode: "rediscover",
    label: "Rediscover",
    description: "Brings back songs you haven't heard in a while.",
    icon: History,
  },
  {
    mode: "drift",
    label: "Drift",
    description: "Loosely follows the list, with a few detours.",
    icon: Route,
  },
  {
    mode: "smooth",
    label: "Smooth",
    description:
      "Flows between songs that sound alike. Songs without audio analysis play last.",
    icon: AudioWaveform,
  },
];

export function shuffleModeLabel(mode: ShuffleMode): string {
  return SHUFFLE_MODES.find((entry) => entry.mode === mode)?.label ?? "Random";
}
