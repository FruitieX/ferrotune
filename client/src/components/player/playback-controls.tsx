import { motion } from "motion/react";
import {
  Shuffle,
  SkipBack,
  SkipForward,
  Play,
  Pause,
  Repeat,
  Repeat1,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAudioEngine, useShuffle, useRepeatMode } from "@/lib/audio/hooks";
import { hapticTap, hapticToggle } from "@/lib/utils/haptic";
import { cn } from "@/lib/utils";

interface PlaybackControlsProps {
  hasTrack: boolean;
  queue?: boolean;
  playbackState: "idle" | "loading" | "playing" | "paused" | "ended" | "error";
}

/** Play/pause and skip buttons - only re-renders when playback state changes */
export function PlaybackControls({
  hasTrack,
  playbackState,
  queue = false,
}: PlaybackControlsProps) {
  const { togglePlayPause, next, previous } = useAudioEngine();
  const { isShuffled, toggleShuffle } = useShuffle();
  const { repeatMode, cycleRepeatMode } = useRepeatMode();

  const isPlaying = playbackState === "playing";
  const isLoading = playbackState === "loading";
  const RepeatIcon = repeatMode === "one" ? Repeat1 : Repeat;
  const playPauseLabel = isLoading ? "Loading" : isPlaying ? "Pause" : "Play";
  const playPauseDisabled = playbackState === "idle" || isLoading;

  const handlePlayPause = () => {
    hapticTap();
    togglePlayPause();
  };
  const handleNext = () => {
    hapticTap();
    next();
  };
  const handlePrevious = () => {
    hapticTap();
    previous();
  };
  const handleShuffle = () => {
    hapticToggle();
    toggleShuffle();
  };
  const handleRepeat = () => {
    hapticToggle();
    cycleRepeatMode();
  };

  return (
    <div
      className={
        queue
          ? "flex h-14 items-center justify-evenly"
          : "flex items-center gap-1 md:gap-2"
      }
    >
      {/* Shuffle - hidden on mobile, shown in more menu */}
      <Button
        variant="ghost"
        size="icon"
        className={cn(
          queue ? "size-11" : "hidden md:flex h-8 w-8",
          isShuffled && "text-primary hover:text-primary",
        )}
        onClick={handleShuffle}
        aria-label="Shuffle"
        aria-pressed={isShuffled}
      >
        <Shuffle className="w-4 h-4" />
      </Button>

      {/* Previous - hidden on mobile, shown in more menu */}
      <Button
        variant="ghost"
        size="icon"
        className={queue ? "size-11" : "hidden md:flex h-8 w-8 md:h-9 md:w-9"}
        onClick={handlePrevious}
        disabled={!hasTrack}
        aria-label="Previous"
      >
        <SkipBack className="w-4 h-4 md:w-5 md:h-5" />
      </Button>

      {/* Play/pause - ghost variant on mobile, default (filled) on desktop */}
      <Button
        variant="ghost"
        size="icon"
        className={queue ? "hidden" : "flex md:hidden h-9 w-9 rounded-full"}
        onClick={handlePlayPause}
        disabled={playPauseDisabled}
        aria-label={playPauseLabel}
      >
        {isLoading ? (
          <motion.div
            animate={{ rotate: 360 }}
            transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
            className="w-4 h-4 border-2 border-foreground border-t-transparent rounded-full"
          />
        ) : isPlaying ? (
          <Pause className="w-4 h-4" />
        ) : (
          <Play className="w-4 h-4 ml-0.5" />
        )}
      </Button>
      <Button
        variant="default"
        size="icon"
        className={
          queue
            ? "size-12 rounded-full"
            : "hidden md:flex h-10 w-10 rounded-full"
        }
        onClick={handlePlayPause}
        disabled={playPauseDisabled}
        aria-label={playPauseLabel}
      >
        {isLoading ? (
          <motion.div
            animate={{ rotate: 360 }}
            transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
            className="w-5 h-5 border-2 border-primary-foreground border-t-transparent rounded-full"
          />
        ) : isPlaying ? (
          <Pause className="w-5 h-5" />
        ) : (
          <Play className="w-5 h-5 ml-0.5" />
        )}
      </Button>

      {/* Next - hidden on mobile, shown in more menu */}
      <Button
        variant="ghost"
        size="icon"
        className={queue ? "size-11" : "hidden md:flex h-8 w-8 md:h-9 md:w-9"}
        onClick={handleNext}
        disabled={!hasTrack}
        aria-label="Next"
      >
        <SkipForward className="w-4 h-4 md:w-5 md:h-5" />
      </Button>

      {/* Repeat - hidden on mobile, shown in more menu */}
      <Button
        variant="ghost"
        size="icon"
        className={cn(
          queue ? "size-11" : "hidden md:flex h-8 w-8",
          repeatMode !== "off" && "text-primary hover:text-primary",
        )}
        onClick={handleRepeat}
        aria-label="Repeat"
        aria-pressed={repeatMode !== "off"}
        data-repeat-mode={repeatMode}
      >
        <RepeatIcon className="w-4 h-4" />
      </Button>
    </div>
  );
}
