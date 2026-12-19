# Ferrotune Admin API - Browse Endpoints Tests
# Tests for artists, albums, songs, genres, and indexes
#
# Test Configuration:
# @requires_fixtures
# @requires_scan

# ============================================================================
# GET /api/artists
# ============================================================================

# Get all artists grouped by first letter
GET {{base_url}}/api/artists
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.artists" exists
jsonpath "$.artists.index" isCollection

# Unauthenticated request should fail
GET {{base_url}}/api/artists
HTTP 401

# ============================================================================
# GET /api/artists/:id
# ============================================================================

# First get an artist ID
GET {{base_url}}/api/artists
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
artist_id: jsonpath "$.artists.index[0].artist[0].id"

# Get artist details
GET {{base_url}}/api/artists/{{artist_id}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.artist" exists
jsonpath "$.artist.id" == "{{artist_id}}"
jsonpath "$.artist.name" exists

# Get nonexistent artist
GET {{base_url}}/api/artists/nonexistent-id
Authorization: Basic {{auth_basic}}
HTTP 404

# ============================================================================
# GET /api/albums/:id
# ============================================================================

# First get an album ID from the artist's paginated album collection
GET {{base_url}}/api/artists/{{artist_id}}/albums
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
album_id: jsonpath "$.albums[0].id"

# Get album details
GET {{base_url}}/api/albums/{{album_id}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.album" exists
jsonpath "$.album.id" == "{{album_id}}"
jsonpath "$.album.name" exists
jsonpath "$.album.songCount" isInteger

# Filtering joined song/album rows must narrow both the page and its total.
GET {{base_url}}/api/search?query=First%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
first_album: jsonpath "$.searchResult.song[0].albumId"
first_song: jsonpath "$.searchResult.song[0].id"

GET {{base_url}}/api/albums/{{first_album}}/songs?sort=trackNumber&filter=fIrSt
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.total" == 1
jsonpath "$.songs" count == 1
jsonpath "$.songs[0].id" == "{{first_song}}"

GET {{base_url}}/api/artists/{{artist_id}}/songs?filter=unmatched-song-title
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.total" == 0
jsonpath "$.songs" count == 0

# Get nonexistent album
GET {{base_url}}/api/albums/nonexistent-id
Authorization: Basic {{auth_basic}}
HTTP 404

# ============================================================================
# GET /api/songs/:id
# ============================================================================

# First get a song ID
GET {{base_url}}/api/songs/match-list
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
song_id: jsonpath "$.songs[0].id"

# Get song details
GET {{base_url}}/api/songs/{{song_id}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.song" exists
jsonpath "$.song.id" == "{{song_id}}"
jsonpath "$.song.title" exists

# Get nonexistent song
GET {{base_url}}/api/songs/nonexistent-id
Authorization: Basic {{auth_basic}}
HTTP 404

# ============================================================================
# GET /api/genres
# ============================================================================

# Get all genres
GET {{base_url}}/api/genres
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.genres" isCollection

# Filter genres by name on the server (case-insensitive substring)
GET {{base_url}}/api/genres?filter=ROC
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.genres.genre" count == 1
jsonpath "$.genres.genre[0].value" == "Rock"

GET {{base_url}}/api/genres?filter=no-such-genre
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.genres.genre" count == 0

# Unauthenticated request should fail
GET {{base_url}}/api/genres
HTTP 401

# ============================================================================
# GET /api/indexes
# ============================================================================

# Get indexes (artists grouped by letter with folder info)
GET {{base_url}}/api/indexes
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.indexes" exists
jsonpath "$.indexes.index" isCollection

# Unauthenticated request should fail
GET {{base_url}}/api/indexes
HTTP 401
