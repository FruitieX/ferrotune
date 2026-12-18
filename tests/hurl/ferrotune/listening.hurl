# Ferrotune Admin API - Listening Statistics Tests
# Tests for listening session logging and statistics retrieval
#
# Test Configuration:
# @requires_fixtures
# @requires_scan

# ============================================================================
# POST /api/listening
# ============================================================================

# First get a song ID to use for listening session
GET {{base_url}}/api/songs/match-list
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
song_id: jsonpath "$.songs[0].id"

# Log a new listening session (duration in seconds)
POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "songId": "{{song_id}}",
  "durationSeconds": 60
}
HTTP 200
[Captures]
session_id: jsonpath "$.sessionId"
[Asserts]
jsonpath "$.sessionId" exists
jsonpath "$.success" == true

# Update an existing session (add more time)
POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{
  "songId": "{{song_id}}",
  "durationSeconds": 120,
  "sessionId": {{session_id}}
}
HTTP 200
[Asserts]
jsonpath "$.sessionId" == {{session_id}}
jsonpath "$.success" == true

# A delayed checkpoint after the final skip must not roll back either field.
POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{song_id}}","startedAt":1767225600000,"durationSeconds":61,"skipped":true}
HTTP 200
[Captures]
final_id: jsonpath "$.sessionId"

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{song_id}}","startedAt":1767225600000,"durationSeconds":5}
HTTP 200
[Asserts]
jsonpath "$.sessionId" == {{final_id}}

GET {{base_url}}/api/listening/stats
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.allTime.totalSeconds" == 181
jsonpath "$.allTime.skipCount" == 1
jsonpath "$.allTime.sessionCount" == 2

# Log without authentication should fail
POST {{base_url}}/api/listening
Content-Type: application/json
{
  "songId": "{{song_id}}",
  "durationSeconds": 60
}
HTTP 401

# ============================================================================
# GET /api/listening/stats
# ============================================================================

# Get listening statistics (uses last7Days, last30Days, thisYear, allTime)
GET {{base_url}}/api/listening/stats
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.last7Days" exists
jsonpath "$.last7Days.totalSeconds" isInteger
jsonpath "$.last7Days.sessionCount" isInteger
jsonpath "$.last7Days.uniqueSongs" isInteger
jsonpath "$.last30Days" exists
jsonpath "$.last30Days.totalSeconds" isInteger
jsonpath "$.thisYear" exists
jsonpath "$.thisYear.totalSeconds" isInteger
jsonpath "$.allTime" exists
jsonpath "$.allTime.totalSeconds" isInteger

# Unauthenticated request should fail
GET {{base_url}}/api/listening/stats
HTTP 401

# ============================================================================
# GET /api/listening/review
# ============================================================================

# Get period review for current year (no periodType param, defaults to year)
GET {{base_url}}/api/listening/review
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.review" exists
jsonpath "$.review.year" isInteger
jsonpath "$.review.totalListeningSecs" isInteger
jsonpath "$.review.totalPlayCount" isInteger
jsonpath "$.review.uniqueTracks" isInteger
jsonpath "$.review.topArtists" isCollection
jsonpath "$.review.topAlbums" isCollection
jsonpath "$.review.topTracks" isCollection
jsonpath "$.availablePeriods" isCollection

# Get period review with specific year
GET {{base_url}}/api/listening/review?year=2025
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.review" exists
jsonpath "$.review.year" == 2025

# Get period review with specific month
GET {{base_url}}/api/listening/review?year=2025&month=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.review" exists
jsonpath "$.review.year" == 2025
jsonpath "$.review.month" == 1

# Unauthenticated request should fail
GET {{base_url}}/api/listening/review
HTTP 401
