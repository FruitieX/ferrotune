import { useAtom, useSetAtom } from "jotai";
import { AudioLines, MicVocal, PictureInPicture2, Timer } from "lucide-react";
import type { MenuComponents } from "@/components/shared/media-menu-items";
import {
  fullscreenPlayerOpenAtom,
  playerDialogAtom,
  showLyricsAtom,
} from "@/lib/store/ui";
import { useIsSmallScreen } from "@/lib/hooks/use-media-query";
import { useCompactPlayer } from "./compact-player";
import { useTimerLabel } from "./sleep-timer";

export function PlayerMenuItems({
  components: { Item, Separator },
}: {
  components: MenuComponents;
}) {
  const [fullscreen, setFullscreen] = useAtom(fullscreenPlayerOpenAtom);
  const [lyrics, setLyrics] = useAtom(showLyricsAtom);
  const setDialog = useSetAtom(playerDialogAtom);
  const compact = useCompactPlayer();
  const small = useIsSmallScreen();
  const timer = useTimerLabel();
  const showingLyrics = fullscreen && lyrics;

  return (
    <>
      <Item
        onClick={() => {
          setLyrics(!showingLyrics);
          setFullscreen(true);
        }}
      >
        <MicVocal className="w-4 h-4 mr-2" />
        {showingLyrics ? "Hide lyrics" : "Show lyrics"}
      </Item>
      <Item onClick={() => setDialog("timer")}>
        <Timer className="w-4 h-4 mr-2" />
        Sleep timer
        {timer && (
          <span className="ml-auto pl-2 tabular-nums text-primary">
            {timer}
          </span>
        )}
      </Item>
      <Item onClick={() => setDialog("info")}>
        <AudioLines className="w-4 h-4 mr-2" />
        Playback information
      </Item>
      {compact && !small && (
        <Item onClick={compact.open} disabled={compact.opening}>
          <PictureInPicture2 className="w-4 h-4 mr-2" />
          Compact player
        </Item>
      )}
      <Separator />
    </>
  );
}
