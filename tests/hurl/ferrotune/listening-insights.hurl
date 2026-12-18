# @requires_fixtures
# @requires_scan
# @copy_fixtures

GET {{base_url}}/api/search?query=Third%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
song: jsonpath "$.searchResult.song[0].id"

# Leap day, then exactly midnight on the next UTC day.
POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{song}}","durationSeconds":5,"startedAt":1709208000000}
HTTP 200

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{song}}","durationSeconds":5,"startedAt":1709251200000,"skipped":true}
HTTP 200

GET {{base_url}}/api/listening/insights?from=2024-03-01&to=2024-03-01&compareFrom=2024-02-01&compareTo=2024-02-29
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.current.sessions" == 1
jsonpath "$.current.skips" == 1
jsonpath "$.current.completions" == 0
jsonpath "$.current.discoveries" == 0
jsonpath "$.comparison.completions" == 1
jsonpath "$.comparison.discoveries" == 1
jsonpath "$.calendar" count == 1
jsonpath "$.calendar[0].date" == "2024-03-01"
jsonpath "$.artists[0].seconds" == 5
jsonpath "$.genres[0].previous" == 5

GET {{base_url}}/api/listening/insights?from=2024-02-29&to=2024-03-01&compareFrom=2024-03-01&compareTo=2024-03-02
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.current.sessions" == 2
jsonpath "$.current.songs" == 1
jsonpath "$.current.discoveries" == 1
jsonpath "$.calendar[0].date" == "2024-02-29"
jsonpath "$.comparison.sessions" == 1

GET {{base_url}}/api/listening/review?year=2024&month=2
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.review.topTracks[0].trackId" == "{{song}}"
jsonpath "$.review.topTracks[0].playCount" == 1

GET {{base_url}}/api/listening/review?year=2024
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.review.topTracks[0].playCount" == 2

GET {{base_url}}/api/listening/review?year=2024&month=13
Authorization: Basic {{auth_basic}}
HTTP 400

GET {{base_url}}/api/listening/insights?from=2024-02-29&to=2024-02-28&compareFrom=2023-01-01&compareTo=2023-12-31
Authorization: Basic {{auth_basic}}
HTTP 400

GET {{base_url}}/api/listening/insights?from=2024-01-01&to=2024-12-31&compareFrom=2023-01-01&compareTo=2023-12-31
HTTP 401

# An earlier scrobble disqualifies a discovery without adding a timed session.
POST {{base_url}}/api/scrobbles
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"id":"{{song}}","time":1700000000000,"submission":true}
HTTP 204

GET {{base_url}}/api/listening/insights?from=2023-01-01&to=2023-12-31&compareFrom=2024-01-01&compareTo=2024-12-31
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.current.sessions" == 0
jsonpath "$.calendar" count == 0
jsonpath "$.comparison.sessions" == 2
jsonpath "$.comparison.discoveries" == 0
jsonpath "$.artists[0].seconds" == 0
jsonpath "$.artists[0].previous" == 10

# Review totals, month picker and playlist candidates share insight visibility.
POST {{base_url}}/api/recycle-bin/mark
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{song}}"]}
HTTP 200

GET {{base_url}}/api/listening/review?year=2024
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.review.totalPlayCount" == 0
jsonpath "$.review.totalListeningSecs" == 0
jsonpath "$.review.topTracks" count == 0
jsonpath "$.review.topArtists" count == 0
jsonpath "$.review.topAlbums" count == 0
jsonpath "$.availablePeriods" count == 0

POST {{base_url}}/api/recycle-bin/restore
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{song}}"]}
HTTP 200

GET {{base_url}}/api/listening/review?year=2024
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.review.totalPlayCount" == 2
jsonpath "$.review.topTracks[0].trackId" == "{{song}}"
jsonpath "$.availablePeriods" count == 3
