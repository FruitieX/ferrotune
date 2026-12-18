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
{"sessionId":"{{session}}","clientId":"radio","sourceType":"playlist","sourceId":"{{playlist}}"}
HTTP 200
[Captures]
live: jsonpath "$.source.instanceId"

GET {{base_url}}/api/queue/autoplay?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
suggestion: jsonpath "$[0].id"
[Asserts]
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

GET {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalEntries" == 1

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
