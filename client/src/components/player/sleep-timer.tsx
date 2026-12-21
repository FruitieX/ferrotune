import { playerDialogAtom } from "@/lib/store/ui";
import { useState, useEffect } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Timer } from "lucide-react";
import { sleepTimerAtom, type SleepTimer } from "@/lib/audio/sleep-timer";
import { isRemoteControllingAtom } from "@/lib/store/session";
import { currentSongAtom } from "@/lib/store/server-queue";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDuration } from "@/lib/utils/format";

function useTimerLabel() {
  const timer = useAtomValue(sleepTimerAtom);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!timer || typeof timer !== "object") return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [timer]);
  const label =
    timer === "track"
      ? "End of track"
      : timer === "album"
        ? "End of album"
        : timer
          ? formatDuration(
              Math.max(0, Math.ceil((timer.deadline - now) / 1000)),
            )
          : "";
  return label;
}

export function SleepTimerButton() {
  const setDialog = useSetAtom(playerDialogAtom);
  const label = useTimerLabel();
  return (
    <Button
      variant="ghost"
      size="sm"
      className={label ? "text-primary" : ""}
      aria-label={label ? "Sleep timer, " + label : "Sleep timer"}
      title={label || "Sleep timer"}
      onClick={() => setDialog("timer")}
    >
      <Timer />
      <span className="hidden sm:inline">{label}</span>
    </Button>
  );
}

function TimerLabel() {
  return useTimerLabel();
}

export function SleepTimerDialog() {
  const [dialog, setDialog] = useAtom(playerDialogAtom);
  const open = dialog === "timer";
  const [timer, setTimer] = useAtom(sleepTimerAtom);
  const remote = useAtomValue(isRemoteControllingAtom);
  const song = useAtomValue(currentSongAtom);
  const choose = (value: SleepTimer | null) => {
    setTimer(value);
    setDialog(null);
  };
  return (
    <Dialog open={open} onOpenChange={() => setDialog(null)}>
      <DialogContent
        overlayClassName="z-[80]"
        className="z-[81] sm:max-w-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <DialogTitle>Sleep timer</DialogTitle>
        <DialogDescription>
          {remote
            ? "Set a timer on the device playing the music."
            : "Pause playback in this tab. The timer clears if you move playback to another device."}
        </DialogDescription>
        {!remote && (
          <>
            <div className="grid grid-cols-3 gap-2">
              {[5, 10, 15, 30, 45, 60].map((minutes) => (
                <Button
                  key={minutes}
                  variant="outline"
                  onClick={() =>
                    choose({ deadline: Date.now() + minutes * 60000 })
                  }
                >
                  {minutes} min
                </Button>
              ))}
            </div>
            <Button variant="outline" onClick={() => choose("track")}>
              End of track
            </Button>
            <Button
              variant="outline"
              disabled={!song?.albumId}
              onClick={() => choose("album")}
            >
              End of album
            </Button>
            <p className="text-xs text-muted-foreground">
              Album mode stops before the next different album in queue order.
            </p>
          </>
        )}
        {timer && (
          <Button onClick={() => choose(null)}>
            Cancel timer · <TimerLabel />
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
