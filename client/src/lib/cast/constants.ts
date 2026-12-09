export const CAST_CLIENT_NAME = "ferrotune-cast";

export function isCastClientName(
  clientName: string | null | undefined,
): boolean {
  return clientName === CAST_CLIENT_NAME;
}

/**
 * Ferrotune's own Cast receiver (`cast-receiver/` in the repo, served from
 * GitHub Pages), registered in the Google Cast SDK Developer Console.
 * `VITE_CHROMECAST_RECEIVER_APP_ID` overrides it for a fork's own receiver.
 */
export const FERROTUNE_CAST_RECEIVER_APP_ID = "3C15F5ED";
