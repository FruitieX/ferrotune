import { useRef, useState, type ComponentProps } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { ShuffleModePicker } from "@/components/shared/shuffle-mode-picker";
import type { ShuffleSettings } from "@/lib/api/generated";
import { useShuffle } from "@/lib/audio/hooks";
import { useHasFinePointer } from "@/lib/hooks/use-media-query";
import { setShuffleAtom } from "@/lib/store/server-queue";
import { flushPendingWrites } from "@/lib/store/server-storage";
import { shuffleDrawerOpenAtom, shuffleSettingsAtom } from "@/lib/store/ui";
import { hapticDouble, hapticToggle } from "@/lib/utils/haptic";
import { shuffleModeLabel } from "@/lib/utils/shuffle-modes";
import { cn } from "@/lib/utils";

const LONG_PRESS_MS = 500;
const TITLE = "Shuffle mode";
const DESCRIPTION = "Picking a mode shuffles what plays next.";

/**
 * The player's shuffle toggle. Holding it down or right-clicking opens the
 * mode picker: a popover here, or the app-wide drawer on touch screens.
 */
export function ShuffleButton({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick" | "asChild">) {
  const { isShuffled, toggleShuffle } = useShuffle();
  const { mode } = useAtomValue(shuffleSettingsAtom);
  const hasFinePointer = useHasFinePointer();
  const setDrawerOpen = useSetAtom(shuffleDrawerOpenAtom);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The click that ends a long press must not toggle shuffle as well.
  const held = useRef(false);

  const openPicker = () => {
    hapticDouble();
    if (hasFinePointer) setPopoverOpen(true);
    else setDrawerOpen(true);
  };
  const cancelPress = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  return (
    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
      <PopoverAnchor asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Shuffle"
          aria-pressed={isShuffled}
          title={`${shuffleModeLabel(mode)} shuffle. Hold or right-click to change the mode.`}
          {...props}
          className={cn(
            "touch-manipulation select-none [-webkit-touch-callout:none]",
            isShuffled && "text-primary hover:text-primary",
            className,
          )}
          onPointerDown={(event) => {
            held.current = false;
            cancelPress();
            if (event.button !== 0) return;
            timer.current = setTimeout(() => {
              held.current = true;
              openPicker();
            }, LONG_PRESS_MS);
          }}
          onPointerUp={cancelPress}
          onPointerLeave={cancelPress}
          onPointerCancel={cancelPress}
          onContextMenu={(event) => {
            event.preventDefault();
            // Touch screens also send this for a long press, sometimes
            // before the timer runs out.
            if (held.current) return;
            held.current = timer.current !== null;
            cancelPress();
            openPicker();
          }}
          onClick={() => {
            if (held.current) {
              held.current = false;
              return;
            }
            hapticToggle();
            toggleShuffle();
          }}
        >
          {children}
        </Button>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        aria-label={TITLE}
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto p-2"
      >
        <div className="px-3 pt-2 pb-1">
          <p className="text-sm font-semibold">{TITLE}</p>
          <p className="text-xs text-muted-foreground">{DESCRIPTION}</p>
        </div>
        <PlayerShuffleModes />
      </PopoverContent>
    </Popover>
  );
}

/** The mode picker on touch screens, shared by every shuffle button. */
export function ShuffleModeDrawer() {
  const [open, setOpen] = useAtom(shuffleDrawerOpenAtom);

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>{TITLE}</DrawerTitle>
          <DrawerDescription>{DESCRIPTION}</DrawerDescription>
        </DrawerHeader>
        <div className="overflow-y-auto overscroll-contain px-2 pb-safe pb-4">
          <PlayerShuffleModes />
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** Picking a mode here also shuffles the playing queue with it. */
function PlayerShuffleModes() {
  const [settings, setSettings] = useAtom(shuffleSettingsAtom);
  const setShuffle = useSetAtom(setShuffleAtom);
  const { isShuffled } = useShuffle();

  const change = async (next: ShuffleSettings) => {
    hapticToggle();
    setSettings(next);
    // The server shuffles by its saved settings, so it needs them first.
    await flushPendingWrites();
    await setShuffle(true);
  };

  return (
    <ShuffleModePicker
      settings={settings}
      onChange={change}
      onPick={() => {
        if (!isShuffled) void setShuffle(true);
      }}
    />
  );
}
