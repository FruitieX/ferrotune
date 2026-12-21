import {
  homeSectionHrefs,
  isRediscoverKind,
  getHomeSectionOption,
} from "@/lib/utils/home-sections";

export function getPlaylistDetailsHref(
  playlistType: string,
  playlistId: string,
): string {
  return playlistType === "smartPlaylist"
    ? `/playlists/smart?id=${encodeURIComponent(playlistId)}`
    : `/playlists/details?id=${encodeURIComponent(playlistId)}`;
}

export function getSongRadioHref(songId: string): string {
  return `/radio/song?id=${encodeURIComponent(songId)}`;
}

export function getQueueSourceHref(source: {
  type: string;
  id?: string | null;
  name?: string | null;
}): string | null {
  switch (source.type) {
    case "library":
      return "/library/songs";
    case "album":
      return source.id
        ? `/library/albums/details?id=${encodeURIComponent(source.id)}`
        : null;
    case "artist":
      return source.id
        ? `/library/artists/details?id=${encodeURIComponent(source.id)}`
        : null;
    case "playlist":
    case "smartPlaylist":
      return source.id ? getPlaylistDetailsHref(source.type, source.id) : null;
    case "artistRadio":
    case "albumRadio":
    case "dailyRadio":
      return source.id
        ? "/radio/" +
            source.type.slice(0, -5) +
            "?id=" +
            encodeURIComponent(source.id) +
            (source.name ? "&name=" + encodeURIComponent(source.name) : "")
        : null;
    case "songRadio":
      return source.id ? getSongRadioHref(source.id) : null;
    case "favorites":
      return "/favorites";
    case "history":
      return "/history";
    case "forgottenFavorites":
      return homeSectionHrefs.forgottenFavorites;
    case "mostPlayedRecently":
      return homeSectionHrefs.mostPlayedRecently;
    case "rediscover":
      return source.id && isRediscoverKind(source.id)
        ? (getHomeSectionOption(source.id).href ?? null)
        : null;
    case "mostLiked":
      return homeSectionHrefs.mostLiked;
    case "similarTracks":
      return "/home/similar-tracks";
    case "albumList":
      switch (source.id) {
        case "random":
          return homeSectionHrefs.discover;
        case "newest":
          return homeSectionHrefs.recentlyAdded;
        default:
          return "/library/albums";
      }
    case "genre":
      return source.name
        ? `/library/genres/details?name=${encodeURIComponent(source.name)}`
        : null;
    default:
      return null;
  }
}
