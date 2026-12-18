import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { toast } from "sonner";
import { Ellipsis } from "lucide-react";
import { cn } from "@/lib/utils";
import { hapticDestructive } from "@/lib/utils/haptic";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
export function QueueOptionsMenu({ className }: { className?: string }) {
  const [auto, setAuto] = useAtom(endlessAutoplayAtom);
  const queueState = useAtomValue(serverQueueStateAtom);
  const clearQueue = useSetAtom(clearQueueAtom);
  const clearUpNext = useSetAtom(clearUpNextAtom);

  const total = queueState?.totalCount ?? 0;
  const upNext = queueState?.upNextCount ?? 0;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Queue options"
          title="Queue options"
          className={cn("text-muted-foreground size-8", className)}
          onClick={(event) => event.stopPropagation()}
        >
          <Ellipsis className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuCheckboxItem checked={auto} onCheckedChange={setAuto}>
          Endless autoplay
        </DropdownMenuCheckboxItem>
        {total > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={upNext === 0}
              onSelect={async () => {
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
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={async () => {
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
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
