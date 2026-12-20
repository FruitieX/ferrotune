import { atomWithServerStorage } from "@/lib/store/server-storage";
import type { AdvancedFilters } from "@/lib/store/ui";
type Scope = "search" | "albums" | "artists" | "songs";
export interface SavedView {
  scope: Scope;
  name: string;
  query: string;
  filters: AdvancedFilters;
}
export const viewsAtom = atomWithServerStorage<SavedView[]>(
  "saved-library-views-v1",
  [],
);
