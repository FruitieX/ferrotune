import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { toast } from "sonner";
import {
  Ellipsis,
  ListPlus,
  ListStart,
  Infinity as InfinityIcon,
} from "lucide-react";

import { hapticDestructive } from "@/lib/utils/haptic";
import { Button } from "@/components/ui/button";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import {
  ResponsiveDropdownMenu,
  drawerMenuComponents,
} from "@/components/shared/responsive-context-menu";
import { DrawerMenuCheckboxItem } from "@/components/shared/drawer-menu";
import {
  clearQueueAtom,
  endlessAutoplayAtom,
  clearUpNextAtom,
  serverQueueStateAtom,
} from "@/lib/store/server-queue";

/**
 * Queue options: "Clear up next" removes only explicitly queued
 * songs and keeps the playlist playing; "Clear all" empties the whole queue.
 */
export function QueueOptionsMenu({
  onSave,
  onJump,
}: {
  onSave?: () => void;
  onJump?: () => void;
}) {
  const [auto, setAuto] = useAtom(endlessAutoplayAtom);
  const queueState = useAtomValue(serverQueueStateAtom);
  const clearQueue = useSetAtom(clearQueueAtom);
  const clearUpNext = useSetAtom(clearUpNextAtom);

  const total = queueState?.totalCount ?? 0;
  const upNext = queueState?.upNextCount ?? 0;

  return (
    <ResponsiveDropdownMenu
      drawerTitle="Queue options"
      trigger={
        <Button
          variant="ghost"
          size="icon"
          aria-label="Queue options"
          title="Queue options"
          className="text-muted-foreground size-8"
          onClick={(event) => event.stopPropagation()}
        >
          <Ellipsis className="size-4" />
        </Button>
      }
      renderMenuContent={(components) => {
        const { Item, Separator } = components;
        return (
          <>
            {components === drawerMenuComponents ? (
              <DrawerMenuCheckboxItem
                checked={auto}
                onCheckedChange={() => setAuto(!auto)}
              >
                <InfinityIcon className="size-5" />
                Endless autoplay
              </DrawerMenuCheckboxItem>
            ) : (
              <DropdownMenuCheckboxItem
                checked={auto}
                onCheckedChange={setAuto}
              >
                Endless autoplay
              </DropdownMenuCheckboxItem>
            )}
            {total > 0 && (
              <>
                {onJump && (
                  <Item onClick={onJump}>
                    <ListStart />
                    Jump to now playing
                  </Item>
                )}
                {onSave && (
                  <Item onClick={onSave}>
                    <ListPlus />
                    Save queue as playlist
                  </Item>
                )}
                <Separator />
                <Item
                  disabled={upNext === 0}
                  onClick={async () => {
                    hapticDestructive();
                    const cleared = await clearUpNext(
                      upNext === 1
                        ? "Cleared 1 track from up next"
                        : `Cleared ${upNext} tracks from up next`,
                    );
                    if (cleared === undefined) return;
                    if (!cleared) {
                      toast.error("Failed to clear up next");
                      return;
                    }
                  }}
                >
                  Clear up next{upNext > 0 ? ` (${upNext})` : ""}
                </Item>
                <Item
                  className="text-destructive focus:text-destructive"
                  onClick={async () => {
                    hapticDestructive();
                    const cleared = await clearQueue(
                      total === 1
                        ? "Cleared 1 track from queue"
                        : `Cleared ${total} tracks from queue`,
                    );
                    if (cleared === undefined) return;
                    if (!cleared) {
                      toast.error("Failed to clear queue");
                      return;
                    }
                  }}
                >
                  Clear all
                </Item>
              </>
            )}
          </>
        );
      }}
    />
  );
}
