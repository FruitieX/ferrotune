# @requires_fixtures
# @requires_scan

POST {{base_url}}/api/radio
Content-Type: application/json
{"sourceType":"songRadio","sourceId":"missing"}
HTTP 401

GET {{base_url}}/api/search?query=First%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
song: jsonpath "$.searchResult.song[0].id"
artist: jsonpath "$.searchResult.song[0].artistId"
album: jsonpath "$.searchResult.song[0].albumId"

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"artistRadio","sourceId":"missing"}
HTTP 404

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"songRadio","sourceId":"{{song}}","filters":{"familiarity":101}}
HTTP 400

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"artistRadio","sourceId":"{{artist}}","filters":{"count":3,"seed":42,"artistSpacing":1}}
HTTP 200
[Captures]
first: jsonpath "$.matches[0].song.id"
second: jsonpath "$.matches[1].song.id"
third: jsonpath "$.matches[2].song.id"
[Asserts]
header "Cache-Control" == "private, no-store"
jsonpath "$.matches" count == 3
jsonpath "$.matches[0].song.artistId" == "{{artist}}"
jsonpath "$.matches[0].reasons" contains "By the seed artist"
jsonpath "$.matches[1].song.artistId" != "{{artist}}"

POST {{base_url}}/api/sessions
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"clientId":"radio","clientName":"Radio"}
HTTP 200
[Captures]
session: jsonpath "$.id"

# Android opens the queue after starting an album without requesting a preview.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","sourceType":"album","sourceId":"{{album}}"}
HTTP 200
[Asserts]
jsonpath "$.window.autoplay" not exists

GET {{base_url}}/api/queue?sessionId={{session}}&includeAutoplay=true&offset=0&limit=100&inlineImages=small
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.autoplay[0].id" exists
jsonpath "$.window.autoplay[0].albumId" != "{{album}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","sourceType":"artistRadio","sourceId":"{{artist}}","filters":{"count":3,"seed":42,"artistSpacing":1}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.window.songs[0].song.id" == "{{first}}"
jsonpath "$.window.songs[1].song.id" == "{{second}}"
jsonpath "$.window.songs[2].song.id" == "{{third}}"

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"dailyRadio","sourceId":"discover","filters":{"count":3}}
HTTP 200
[Captures]
mix: jsonpath "$.matches[0].song.id"

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"dailyRadio","sourceId":"discover","filters":{"count":3}}
HTTP 200
[Asserts]
jsonpath "$.matches[0].song.id" == "{{mix}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","sourceType":"other","songIds":["{{song}}"]}
HTTP 200
[Captures]
instance: jsonpath "$.source.instanceId"

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","instanceId":"{{instance}}","currentIndex":0,"songId":"{{song}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" == 0

PUT {{base_url}}/api/preferences/endless-autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value":true}
HTTP 200

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"other","instanceId":"{{instance}}","currentIndex":0,"songId":"{{song}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" == 0

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","instanceId":"stale","currentIndex":0,"songId":"{{song}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" == 0

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","instanceId":"{{instance}}","currentIndex":0,"songId":"{{song}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" > 0

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","instanceId":"{{instance}}","currentIndex":0,"songId":"{{song}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" == 0

# Continuing a live queue must leave its source playlist intact.
POST {{base_url}}/api/playlists
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"name":"Autoplay source","entries":[{"songId":"{{song}}"}]}
HTTP 200
[Captures]
playlist: jsonpath "$.playlistId"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","sourceType":"playlist","sourceId":"{{playlist}}","includeAutoplay":true}
HTTP 200
[Captures]
initialPick: jsonpath "$.window.autoplay[0].id"
live: jsonpath "$.source.instanceId"

GET {{base_url}}/api/queue/autoplay?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
suggestion: jsonpath "$[0].id"
following: jsonpath "$[1].id"
[Asserts]
jsonpath "$[0].id" == "{{initialPick}}"
jsonpath "$[0].id" != "{{song}}"

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 1
jsonpath "$.upNextCount" == 0

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","instanceId":"{{live}}","currentIndex":0,"songId":"{{song}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" > 0

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.songs[1].song.id" == "{{suggestion}}"
jsonpath "$.totalCount" == 2
jsonpath "$.currentIndex" == 1
jsonpath "$.upNextCount" == 0

# Only the final page carries suggestions, outside the count and positions.
GET {{base_url}}/api/queue?sessionId={{session}}&includeAutoplay=true&offset=0&limit=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.autoplay" not exists

GET {{base_url}}/api/queue?sessionId={{session}}&includeAutoplay=true&offset=1&limit=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.autoplay[0].id" == "{{following}}"
jsonpath "$.window.songs" count == 1
jsonpath "$.totalCount" == 2

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&includeAutoplay=true
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.autoplay[0].id" == "{{following}}"

GET {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalEntries" == 1

# Jump over both an Up Next block and unplayed source tracks.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","sourceType":"other","shuffle":true,"startSongId":"{{first}}","songIds":["{{first}}","{{second}}"]}
HTTP 200
[Captures]
jump: jsonpath "$.source.instanceId"

POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{third}}"],"position":"next"}
HTTP 200

GET {{base_url}}/api/queue/autoplay?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
skip: jsonpath "$[0].id"
target: jsonpath "$[1].id"

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","instanceId":"{{jump}}","currentIndex":0,"songId":"{{first}}","through":["{{target}}"]}
HTTP 200
[Asserts]
jsonpath "$.addedCount" == 0

POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"radio","instanceId":"{{jump}}","currentIndex":0,"songId":"{{first}}","through":["{{skip}}","{{target}}"]}
HTTP 200
[Asserts]
jsonpath "$.newIndex" == 4
jsonpath "$.addedCount" == 2
jsonpath "$.upNextCount" == 0

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.isShuffled" == true
jsonpath "$.historyStart" == 0
jsonpath "$.currentIndex" == 4
jsonpath "$.totalCount" == 5
jsonpath "$.upNextCount" == 0
jsonpath "$.window.songs[1].song.id" == "{{third}}"
jsonpath "$.window.songs[2].song.id" == "{{second}}"
jsonpath "$.window.songs[3].song.id" == "{{skip}}"
jsonpath "$.window.songs[4].song.id" == "{{target}}"

POST {{base_url}}/api/songs/{{song}}/like
Authorization: Basic {{auth_basic}}
HTTP 200

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"albumRadio","sourceId":"{{album}}","filters":{"familiarity":100}}
HTTP 200
[Asserts]
jsonpath "$.matches[0].song.id" == "{{song}}"
jsonpath "$.matches[0].reasons" contains "You liked this song"
jsonpath "$.matches[0].reasons" contains "From the seed album"

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{song}}","durationSeconds":3,"skipped":true}
HTTP 200

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"artistRadio","sourceId":"{{artist}}"}
HTTP 200
[Asserts]
jsonpath "$.matches[*].song.id" not contains "{{song}}"

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"songRadio","sourceId":"{{song}}","filters":{"excludeRecentDays":0,"excludeSongIds":["{{second}}"]}}
HTTP 200
[Asserts]
jsonpath "$.matches[0].song.id" == "{{song}}"
jsonpath "$.matches[0].reasons" contains "Downranked for skips"
jsonpath "$.matches[*].song.id" not contains "{{second}}"

PUT {{base_url}}/api/songs/{{first}}/shuffle-exclude
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"excluded":true}
HTTP 200

PUT {{base_url}}/api/songs/{{third}}/disabled
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"disabled":true}
HTTP 200

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"songRadio","sourceId":"{{second}}","filters":{"excludeRecentDays":0}}
HTTP 200
[Asserts]
jsonpath "$.matches[0].song.id" == "{{second}}"
jsonpath "$.matches[*].song.id" not contains "{{first}}"
jsonpath "$.matches[*].song.id" not contains "{{third}}"

# A known ID must stop working when the account loses folder access.
GET {{base_url}}/api/users/me
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
user: jsonpath "$.id"

PUT {{base_url}}/api/users/{{user}}/library-access
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"folderIds":[]}
HTTP 200

POST {{base_url}}/api/radio
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sourceType":"songRadio","sourceId":"{{second}}"}
HTTP 404
