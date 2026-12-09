# Ferrotune Admin API - Media Streaming Tests
# Tests for stream, cover-art, and download endpoints
#
# Test Configuration:
# @requires_fixtures
# @requires_scan

# ============================================================================
# GET /api/stream
# ============================================================================

# First get a song ID
GET {{base_url}}/api/songs/match-list
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
song_id: jsonpath "$.songs[0].id"

# Stream audio (returns audio content-type)
GET {{base_url}}/api/stream?id={{song_id}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
header "Content-Type" contains "audio"

# Streaming nonexistent song should fail
GET {{base_url}}/api/stream?id=nonexistent-id
Authorization: Basic {{auth_basic}}
HTTP 404

# Unauthenticated request should fail
GET {{base_url}}/api/stream?id={{song_id}}
HTTP 401

# An offset transcode is temporary and must not create a completed canonical
# cache entry.
GET {{base_url}}/api/transcode-cache/status?id={{song_id}}&format=opus&maxBitRate=192
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.complete" == false

GET {{base_url}}/api/stream?id={{song_id}}&format=opus&maxBitRate=192&timeOffset=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
header "Content-Type" == "audio/ogg"

GET {{base_url}}/api/transcode-cache/status?id={{song_id}}&format=opus&maxBitRate=192
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.complete" == false

# A canonical transcode is persisted and becomes reusable for later seeks.
GET {{base_url}}/api/stream?id={{song_id}}&format=opus&maxBitRate=192
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
header "Content-Type" == "audio/ogg"

GET {{base_url}}/api/transcode-cache/status?id={{song_id}}&format=opus&maxBitRate=192
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.complete" == true

# ============================================================================
# GET /api/cover-art
# ============================================================================

# ============================================================================
# GET /api/songs/{id}/waveform with a media URL token
# ============================================================================

# The Cast receiver only has the media URL token from its stream URLs, and
# draws the waveform with it.
POST {{base_url}}/api/auth/login
Content-Type: application/json
{
  "username": "{{username}}",
  "password": "{{password}}",
  "clientName": "hurl-cast-receiver"
}
HTTP 200
[Captures]
media_url_token: jsonpath "$.urlToken"

# The scan here computes no waveforms, so getting past authentication shows as
# "no waveform data" rather than 401.
GET {{base_url}}/api/songs/{{song_id}}/waveform?urlToken={{media_url_token}}
HTTP 404
[Asserts]
body contains "No waveform data"

GET {{base_url}}/api/songs/{{song_id}}/waveform
HTTP 401

# The media token still opens nothing but media
GET {{base_url}}/api/songs/{{song_id}}?urlToken={{media_url_token}}
HTTP 401

# Get cover art for the captured song - response depends on whether cover exists
# Just expect a successful response or 404 (no cover)
GET {{base_url}}/api/cover-art?id={{song_id}}
Authorization: Basic {{auth_basic}}
HTTP *

# Unauthenticated request should fail
GET {{base_url}}/api/cover-art?id={{song_id}}
HTTP 401

# The display tier serves covers no larger than 720 px as they are
GET {{base_url}}/api/cover-art?id={{song_id}}&size=display
Authorization: Basic {{auth_basic}}
HTTP *
[Asserts]
status != 500

# ============================================================================
# GET /api/download
# ============================================================================

# Download audio file
GET {{base_url}}/api/download?id={{song_id}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
header "Content-Type" contains "audio"

# Download nonexistent song should fail
GET {{base_url}}/api/download?id=nonexistent-id
Authorization: Basic {{auth_basic}}
HTTP 404

# Unauthenticated request should fail
GET {{base_url}}/api/download?id={{song_id}}
HTTP 401
