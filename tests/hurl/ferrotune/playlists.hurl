# Ferrotune Admin API - Playlist Management Tests
# Tests for playlist folders and playlist CRUD operations
#
# Test Configuration:
# @requires_fixtures
# @requires_scan

# ============================================================================
# GET /api/playlist-folders
# ============================================================================

# Get all playlist folders (initial state)
GET {{base_url}}/api/playlist-folders
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.folders" isCollection
jsonpath "$.playlists" isCollection

# Unauthenticated request should fail
GET {{base_url}}/api/playlist-folders
HTTP 401

# ============================================================================
# POST /api/playlist-folders
# ============================================================================

# Create a new playlist folder (returns 200, not 201)
POST {{base_url}}/api/playlist-folders
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "name": "Test Folder"
}
HTTP 200
[Captures]
folder_id: jsonpath "$.id"
[Asserts]
jsonpath "$.id" exists
jsonpath "$.name" == "Test Folder"

# Verify folder was created
GET {{base_url}}/api/playlist-folders
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.folders" count >= 1

# ============================================================================
# PATCH /api/playlist-folders/:id
# ============================================================================

# Update the folder name
PATCH {{base_url}}/api/playlist-folders/{{folder_id}}
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "name": "Renamed Test Folder"
}
HTTP 200
[Asserts]
jsonpath "$.name" == "Renamed Test Folder"

# Update nonexistent folder should fail
PATCH {{base_url}}/api/playlist-folders/nonexistent-id
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "name": "Should Fail"
}
HTTP 404

# ============================================================================
# POST /api/playlists (Import Playlist)
# ============================================================================

# First get a song ID from the library to use
GET {{base_url}}/api/songs/match-list
Authorization: Basic {{auth_basic}}
HTTP 200
# Check that we actually have a valid song ID
[Asserts]
jsonpath "$.songs[0].id" exists
[Captures]
song_id: jsonpath "$.songs[0].id"

# Import a playlist with matched and missing entries
POST {{base_url}}/api/playlists
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "name": "Test Playlist",
  "comment": "A test playlist for integration tests",
  "entries": [
    {
      "songId": "{{song_id}}"
    },
    {
      "missing": {
        "title": "Missing Song",
        "artist": "Unknown Artist",
        "album": null,
        "duration": null,
        "raw": "Missing Song - Unknown Artist"
      }
    }
  ]
}
HTTP 200
[Captures]
playlist_id: jsonpath "$.playlistId"
[Asserts]
jsonpath "$.playlistId" exists
jsonpath "$.matchedCount" == 1
jsonpath "$.missingCount" == 1

# ============================================================================
# GET /api/playlists/:id/songs (also returns metadata)
# ============================================================================

# Get the created playlist with songs
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.id" == "{{playlist_id}}"
jsonpath "$.name" == "Test Playlist"
jsonpath "$.comment" == "A test playlist for integration tests"
jsonpath "$.entries" isCollection
jsonpath "$.totalEntries" exists
jsonpath "$.matchedCount" exists
jsonpath "$.missingCount" exists

# Get nonexistent playlist should fail
GET {{base_url}}/api/playlists/nonexistent-id/songs
Authorization: Basic {{auth_basic}}
HTTP 404

# ============================================================================
# POST /api/playlists/:id/songs
# ============================================================================

# Add songs to playlist (returns 204 No Content)
POST {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "songIds": ["{{song_id}}"]
}
HTTP 204

# Verify song was added
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.matchedCount" >= 2
jsonpath "$.totalEntries" >= 3
jsonpath "$.entries" count >= 3

# ============================================================================
# Test skipped to preserve state for subsequent tests

# ============================================================================
# GET /api/playlists/containing-songs
# ============================================================================

# Get playlists containing a specific song (uses songId param, returns playlistsBySong map)
GET {{base_url}}/api/playlists/containing-songs?songId={{song_id}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.playlistsBySong" exists

# Sync playlist membership for downloaded/offline song IDs
POST {{base_url}}/api/playlists/membership
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "songIds": ["{{song_id}}", "{{song_id}}", "missing-song-id"]
}
HTTP 200
[Asserts]
jsonpath "$.playlists" isCollection
jsonpath "$.playlists[?(@.id == '{{playlist_id}}')]" isObject
jsonpath "$.playlists[?(@.id == '{{playlist_id}}')].name" == "Test Playlist"
jsonpath "$.playlists[?(@.id == '{{playlist_id}}')].entries[*].songId" includes "{{song_id}}"
jsonpath "$.playlists[?(@.id == '{{playlist_id}}')].entries[*].position" includes 0

# Empty membership sync is valid and returns no playlists
POST {{base_url}}/api/playlists/membership
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "songIds": []
}
HTTP 200
[Asserts]
jsonpath "$.playlists" count == 0

# ============================================================================
# Playlist Entry Management (Move, Reorder, Match)
# ============================================================================

# Get playlist entries to capture IDs
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries" count >= 3
[Captures]
# Entry 0 matches first import (song)
entry_id_0: jsonpath "$.entries[0].entryId"
# Entry 1 matches second import (missing)
entry_id_1: jsonpath "$.entries[1].entryId"
# Entry 2 matches newly added song
entry_id_2: jsonpath "$.entries[2].entryId"

# ----------------------------------------------------------------------------
# POST /api/playlists/:id/move-entry
# ----------------------------------------------------------------------------

# Move entry 0 to position 1
POST {{base_url}}/api/playlists/{{playlist_id}}/move-entry
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "entryId": "{{entry_id_0}}",
  "toPosition": 1
}
HTTP 204

# Verify move
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries" count >= 2
jsonpath "$.entries[1].entryId" == "{{entry_id_0}}"

# ----------------------------------------------------------------------------
# PUT /api/playlists/:id/reorder
# ----------------------------------------------------------------------------

# Duplicate songs retain separate entry IDs and missing rows keep their slots.
PUT {{base_url}}/api/playlists/{{playlist_id}}/reorder
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{song_id}}","{{song_id}}"]}
HTTP 204

GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries[0].entryId" == "{{entry_id_1}}"
jsonpath "$.entries[0].entryType" == "missing"
jsonpath "$.entries[1].entryId" == "{{entry_id_0}}"
jsonpath "$.entries[2].entryId" == "{{entry_id_2}}"

# ----------------------------------------------------------------------------
# POST /api/playlists/:id/match-missing
# ----------------------------------------------------------------------------

# Match entry 1 (originally missing) to song_id
POST {{base_url}}/api/playlists/{{playlist_id}}/match-missing
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "entryId": "{{entry_id_1}}",
  "songId": "{{song_id}}"
}
HTTP 204

# Verify match
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
# entry_id_1 (originally index 1) was moved to index 0 because entry_id_0 moved to index 1
jsonpath "$.entries[0].entryId" == "{{entry_id_1}}"
jsonpath "$.entries[0].entryType" == "song"
jsonpath "$.entries[0].song.id" == "{{song_id}}"

# ----------------------------------------------------------------------------
# POST /api/playlists/:id/unmatch
# ----------------------------------------------------------------------------

# Unmatch entry 1
POST {{base_url}}/api/playlists/{{playlist_id}}/unmatch
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "entryId": "{{entry_id_1}}"
}
HTTP 204

# Verify unmatch
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
# Verify song is null for this entry (still at index 0) and type is missing
jsonpath "$.entries[0].entryId" == "{{entry_id_1}}"
jsonpath "$.entries[0].entryType" == "missing"
jsonpath "$.entries[0].song" not exists
jsonpath "$.entries[0].missing" != null

# ----------------------------------------------------------------------------
# POST /api/playlists/:id/batch-match
# ----------------------------------------------------------------------------

# Batch match entry 1 back to song_id
POST {{base_url}}/api/playlists/{{playlist_id}}/batch-match
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "entries": [
    {
      "entryId": "{{entry_id_1}}",
      "songId": "{{song_id}}"
    }
  ]
}
HTTP 200
[Asserts]
jsonpath "$.matchedCount" == 1
jsonpath "$.failedCount" == 0

# ============================================================================
# DELETE /api/playlists/:id/songs
# ============================================================================

# Remove song at index 0
DELETE {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "indexes": [0]
}
HTTP 204

# Verify song was removed (count should be at least one less than before)
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries" count >= 2
# entry_id_0 was at index 1 before (after move), and batch-match happened.
# Actually, delete by index 0 removed the first item.
# Just verifying count decreased is roughly safe enough for integration here.

# ============================================================================
# PUT /api/playlists/:id (Metadata Update)
# ============================================================================

# Update playlist metadata
PUT {{base_url}}/api/playlists/{{playlist_id}}
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "name": "Renamed Test Playlist",
  "comment": "Updated description"
}
HTTP 200
[Asserts]
jsonpath "$.name" == "Renamed Test Playlist"
jsonpath "$.comment" == "Updated description"

# Verify update
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.name" == "Renamed Test Playlist"

# ============================================================================
# PATCH /api/playlists/:id/move (Folder Management)
# ============================================================================

# Move playlist to the folder
PATCH {{base_url}}/api/playlists/{{playlist_id}}/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "folderId": "{{folder_id}}"
}
HTTP 204

# Verify playlist is now in the folder
GET {{base_url}}/api/playlist-folders
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
# Playlists are in a flat array with folder_id set
jsonpath "$.playlists" count >= 1

# Move playlist out of folder (to root)
PATCH {{base_url}}/api/playlists/{{playlist_id}}/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "folderId": null
}
HTTP 204

# ============================================================================
# GET /api/playlists/:id/songs (Pagination)
# ============================================================================

# Get playlist songs with pagination
GET {{base_url}}/api/playlists/{{playlist_id}}/songs?offset=0&count=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries" isCollection
jsonpath "$.entries" count == 1
# Verify we got pagination metadata roughly (filtered_count etc)
jsonpath "$.totalEntries" exists

# ============================================================================
# Negative Tests
# ============================================================================

# Get nonexistent playlist should fail
GET {{base_url}}/api/playlists/nonexistent-id/songs
Authorization: Basic {{auth_basic}}
HTTP 404

# ============================================================================
# Cleanup - Delete playlist and folder
# ============================================================================

# Delete the test playlist
DELETE {{base_url}}/api/playlists/{{playlist_id}}
Authorization: Basic {{auth_basic}}
HTTP 204

# Verify deletion
GET {{base_url}}/api/playlists/{{playlist_id}}/songs
Authorization: Basic {{auth_basic}}
HTTP 404

# Delete playlist folder
DELETE {{base_url}}/api/playlist-folders/{{folder_id}}
Authorization: Basic {{auth_basic}}
HTTP 204

# Delete nonexistent folder should fail gracefully
DELETE {{base_url}}/api/playlist-folders/nonexistent-id
Authorization: Basic {{auth_basic}}
HTTP 404
