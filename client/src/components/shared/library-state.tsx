import { Link } from "react-router-dom";
import { useAtomValue, useSetAtom } from "jotai";
import type { LucideIcon } from "lucide-react";
import {
  advancedFiltersAtom,
  hasActiveFiltersAtom,
  libraryFilterAtom,
} from "@/lib/store/ui";
import { Button } from "@/components/ui/button";
import { EmptyState } from "./empty-state";

export function LibraryState({
  kind,
  icon,
  failed,
  retry,
}: {
  kind: string;
  icon: LucideIcon;
  failed: boolean;
  retry: () => void;
}) {
  const filter = useAtomValue(libraryFilterAtom);
  const advanced = useAtomValue(hasActiveFiltersAtom);
  const clearText = useSetAtom(libraryFilterAtom);
  const clearAdvanced = useSetAtom(advancedFiltersAtom);
  const filtered = !!filter || (kind !== "genres" && advanced);
  if (failed)
    return (
      <EmptyState
        icon={icon}
        title={`Couldn’t load ${kind}`}
        action={<Button onClick={retry}>Try again</Button>}
      />
    );
  if (filtered)
    return (
      <EmptyState
        icon={icon}
        title={`No ${kind} match your filters`}
        action={
          <Button
            onClick={() => {
              clearText("");
              clearAdvanced({});
            }}
          >
            Clear filters
          </Button>
        }
      />
    );
  return (
    <EmptyState
      icon={icon}
      title={`No ${kind} in your library`}
      description="Add music or scan your music folders to get started."
      action={
        <Button asChild>
          <Link to="/import">Manage music</Link>
        </Button>
      }
    />
  );
}
