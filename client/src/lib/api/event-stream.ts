import { getClient, type FerrotuneClient } from "@/lib/api/client";

// EventSource reconnects by itself, but only with the URL it was created with,
// and unreliably when a proxy keeps a dead connection half-open or the browser
// throttles background tabs. So every retry opens a new one.
const RECONNECT_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/**
 * Keep a server event stream open until the returned function is called.
 *
 * The URL carries a short-lived URL token, so it is built anew for each attempt
 * from the current client (token refreshes replace the client) after making
 * sure the token is valid. EventSource doesn't tell why it failed, so a stream
 * that never opened gets a new token even if the old one looks valid.
 */
export function openEventStream(
  getUrl: (client: FerrotuneClient) => string,
  onMessage: (event: MessageEvent<string>) => void,
): () => void {
  let closed = false;
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let rejected = false;

  const retry = () => {
    if (closed) return;
    const delay =
      RECONNECT_BACKOFF_MS[
        Math.min(failures, RECONNECT_BACKOFF_MS.length - 1)
      ]!;
    failures += 1;
    timer = setTimeout(() => void connect(), delay);
  };

  const connect = async () => {
    try {
      await getClient()?.ensureUrlToken({ force: rejected });
    } catch {
      retry();
      return;
    }
    if (closed) return;
    const client = getClient();
    if (!client) {
      retry();
      return;
    }

    rejected = true;
    const current = new EventSource(getUrl(client));
    source = current;
    current.onopen = () => {
      rejected = false;
    };
    current.onmessage = (event: MessageEvent<string>) => {
      // Only data proves the stream works, so only data resets the backoff.
      failures = 0;
      onMessage(event);
    };
    current.onerror = () => {
      current.close();
      retry();
    };
  };

  void connect();

  return () => {
    closed = true;
    clearTimeout(timer);
    source?.close();
  };
}
