import { useState } from "react";
import { useAtom } from "jotai";
import { Bookmark, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { atomWithServerStorage } from "@/lib/store/server-storage";
import { advancedFiltersAtom, type AdvancedFilters } from "@/lib/store/ui";

type Scope = "search" | "albums" | "artists" | "songs";
interface SavedView {
  scope: Scope;
  name: string;
  query: string;
  filters: AdvancedFilters;
}
const viewsAtom = atomWithServerStorage<SavedView[]>(
  "saved-library-views-v1",
  [],
);

export function SavedViews({
  scope,
  query,
  onApply,
}: {
  scope: Scope;
  query: string;
  onApply: (query: string) => void;
}) {
  const [views, setViews] = useAtom(viewsAtom);
  const [allFilters, setFilters] = useAtom(advancedFiltersAtom);
  // Persist only the criteria used by this tab's request.
  const {
    minRating,
    maxRating,
    starredOnly,
    musicFolderId,
    artistFilter,
    minYear,
    maxYear,
    genre,
  } = allFilters;
  const artistFilters = {
    minRating,
    maxRating,
    starredOnly,
    musicFolderId,
    artistFilter,
  };
  const filters =
    scope === "artists"
      ? artistFilters
      : scope === "albums"
        ? { ...artistFilters, minYear, maxYear, genre }
        : allFilters;
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  const saved = views.filter((view) => view.scope === scope);
  const label = scope === "search" ? "Saved searches" : "Saved filters";
  const active = Object.values(filters).some(
    (v) => v !== undefined && v !== false && v !== "",
  );
  const canSave = active || query.trim().length >= (scope === "search" ? 2 : 1);
  const duplicate = saved.some(
    (view) => view.name.toLowerCase() === name.trim().toLowerCase(),
  );
  const apply = (view: SavedView, filtersOnly = false) => {
    setFilters(view.filters);
    onApply(filtersOnly ? query : view.query);
    setOpen(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setName(query.trim().slice(0, 80));
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 size-9"
          title={label}
          aria-label={label}
        >
          <Bookmark className="size-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
        <DialogTitle>{label}</DialogTitle>
        <DialogDescription>
          {canSave
            ? "Save the current text and advanced filters to your account."
            : "Enter a search term or apply a filter to save it here."}
        </DialogDescription>
        {canSave && (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim() || duplicate) return;
              setViews((current) => [
                { scope, name: name.trim(), query: query.trim(), filters },
                ...current,
              ]);
              setName("");
            }}
          >
            <Input
              aria-label="Saved name"
              placeholder="Name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
            />
            <Button type="submit" disabled={!name.trim() || duplicate}>
              Save
            </Button>
          </form>
        )}
        {canSave && duplicate && (
          <p className="text-sm text-muted-foreground">
            Choose a different name.
          </p>
        )}
        <div className="divide-y">
          {saved.map((view) => {
            const count = Object.values(view.filters).filter(
              (v) => v !== undefined && v !== false && v !== "",
            ).length;
            return (
              <div key={view.name} className="flex items-center gap-1 py-1">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left p-2 rounded-md hover:bg-accent"
                  onClick={() => apply(view)}
                >
                  <span className="block truncate font-medium">
                    {view.name}
                  </span>
                  <span className="block text-xs text-muted-foreground truncate">
                    {[
                      view.query,
                      count ? `${count} filter${count === 1 ? "" : "s"}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
                {count > 0 && query !== view.query && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => apply(view, true)}
                  >
                    Filters only
                  </Button>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Delete ${view.name}`}
                  onClick={() =>
                    setViews((current) =>
                      current.filter(
                        (entry) =>
                          entry.scope !== scope || entry.name !== view.name,
                      ),
                    )
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
