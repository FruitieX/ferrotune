import { atom } from "jotai";
import { serverConnectionAtom } from "@/lib/store/auth";
import type { UserInfo } from "@/lib/api/types";

// Current user info - null when not loaded yet
export const currentUserAtom = atom<UserInfo | null>(null);

// Derived atom for checking if current user is admin
export const isCurrentUserAdminAtom = atom((get) => {
  const user = get(currentUserAtom);
  return user?.isAdmin ?? false;
});

/**
 * Whether to offer the tagger, which is admin-only. Until the user is loaded,
 * the saved connection answers, so it is right from the first render on. The
 * server has the final say.
 */
export const canEditLibraryAtom = atom((get) => {
  const user = get(currentUserAtom) ?? get(serverConnectionAtom);
  return user?.isAdmin !== false;
});
