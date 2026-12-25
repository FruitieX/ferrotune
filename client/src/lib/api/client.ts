import type { ServerConnection } from "./types";
import { ClientTransport } from "./transport";
import { library } from "./domains/library";
import { history } from "./domains/history";
import { playlists } from "./domains/playlists";
import { queue } from "./domains/queue";
import { admin } from "./domains/admin";
import { scanner } from "./domains/scanner";
import { tagger } from "./domains/tagger";
import { taggerSession } from "./domains/tagger-session";

export {
  FerrotuneApiError,
  getClientName,
  suppressNetworkErrorToasts,
  setNetworkErrorToastsSuppressedForOfflineMode,
} from "./transport";
export type { ImportFromFileOptions } from "./domains/tagger-session";

const endpoints = {
  ...library,
  ...history,
  ...playlists,
  ...queue,
  ...admin,
  ...scanner,
  ...tagger,
  ...taggerSession,
};
// Keep one shared prototype and one authentication lifecycle for every domain.
class Client extends ClientTransport {}
Object.assign(Client.prototype, endpoints);
export type FerrotuneClient = Omit<
  ClientTransport,
  "request" | "buildAdminUrl" | "getAuthorizationHeader" | "addUrlToken"
> &
  typeof endpoints;
export const FerrotuneClient: new (
  connection: ServerConnection,
) => FerrotuneClient = Client as new (
  connection: ServerConnection,
) => Client & typeof endpoints;

// Singleton instance - will be initialized when user connects
let clientInstance: FerrotuneClient | null = null;

export function initializeClient(
  connection: ServerConnection,
): FerrotuneClient {
  // A replaced client must not keep refreshing its own token.
  clientInstance?.stopUrlTokenAutoRefresh();
  clientInstance = new FerrotuneClient(connection);
  return clientInstance;
}

export function getClient(): FerrotuneClient | null {
  return clientInstance;
}

export function clearClient(): void {
  clientInstance?.stopUrlTokenAutoRefresh();
  clientInstance = null;
}
