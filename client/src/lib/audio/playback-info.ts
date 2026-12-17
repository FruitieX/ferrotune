/** Mirror media_stream::stream for the active request. Never retain a URL token. */
export function streamDetails(
  src: string,
  songId: string,
  suffix: string,
  sourceRate: number | null,
) {
  if (!src) return null;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (
    !url.pathname.endsWith("/api/stream") ||
    url.searchParams.get("id") !== songId
  )
    return null;
  const params = url.searchParams;
  const format = params.get("format") ?? "opus";
  const transcoded =
    (params.has("format") ||
      params.has("maxBitRate") ||
      params.has("timeOffset")) &&
    (format === "opus" || format === "ogg");
  return {
    transcoded,
    format: transcoded ? "Opus" : suffix.toUpperCase(),
    rate: transcoded ? Number(params.get("maxBitRate") ?? 128) : sourceRate,
    offset: transcoded && Number(params.get("timeOffset")) > 0,
  };
}
