# @requires_fixtures
# @requires_scan

POST {{base_url}}/api/sessions
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"clientId":"queue-tools","clientName":"Queue tools"}
HTTP 200
[Captures]
session: jsonpath "$.id"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","startIndex":1,"clientId":"queue-tools"}
HTTP 200
[Captures]
first: jsonpath "$.window.songs[0].song.id"
current: jsonpath "$.window.songs[1].song.id"
next: jsonpath "$.window.songs[2].song.id"
seconds: jsonpath "$.window.songs[1].song.duration"
count: jsonpath "$.totalCount"
[Asserts]
jsonpath "$.currentIndex" == 1

POST {{base_url}}/api/queue/playlist
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","name":"Empty","scope":"upNext"}
HTTP 400

POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{current}}"],"position":"next"}
HTTP 200
[Captures]
total: jsonpath "$.totalCount"

GET {{base_url}}/api/queue/tools?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.remainingSeconds" > {{seconds}}
jsonpath "$.upNextSeconds" == {{seconds}}
jsonpath "$.matches" count == 0

GET {{base_url}}/api/queue/tools?sessionId={{session}}&query=tRaCk%20FlAc
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.matchCount" >= 2
jsonpath "$.matches[0].title" contains "FLAC"
jsonpath "$.matches[0].coverArt" isString
jsonpath "$.matches[0].duration" > 0

POST {{base_url}}/api/queue/playlist
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","name":"All tracks","scope":"entire"}
HTTP 200
[Captures]
entire: jsonpath "$.playlistId"
[Asserts]
jsonpath "$.matchedCount" == {{total}}

GET {{base_url}}/api/playlists/{{entire}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries[0].song.id" == "{{first}}"
jsonpath "$.entries[1].song.id" == "{{current}}"
jsonpath "$.entries[2].song.id" == "{{current}}"
jsonpath "$.entries[3].song.id" == "{{next}}"

POST {{base_url}}/api/queue/playlist
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","name":"From here","scope":"remaining"}
HTTP 200
[Captures]
remaining: jsonpath "$.playlistId"
[Asserts]
jsonpath "$.matchedCount" == {{count}}

GET {{base_url}}/api/playlists/{{remaining}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries[0].song.id" == "{{current}}"
jsonpath "$.entries[1].song.id" == "{{current}}"
jsonpath "$.entries[2].song.id" == "{{next}}"

POST {{base_url}}/api/queue/playlist
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","name":"Requests","scope":"upNext"}
HTTP 200
[Captures]
requests: jsonpath "$.playlistId"
[Asserts]
jsonpath "$.matchedCount" == 1

GET {{base_url}}/api/playlists/{{requests}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries[0].song.id" == "{{current}}"

# Repeated entries beyond the first window remain separate search results.
GET {{base_url}}/api/search?query=FLAC&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
hit: jsonpath "$.searchResult.song[0].id"

POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}","{{hit}}"],"position":"next"}
HTTP 200

GET {{base_url}}/api/queue/tools?sessionId={{session}}&query=flac&offset=50
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.matchCount" >= 62
jsonpath "$.matches[0].position" >= 50
jsonpath "$.matches[0].title" contains "FLAC"

# A materialized shuffled queue is saved in display order.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","songIds":["{{first}}","{{current}}","{{next}}"],"shuffle":true,"startIndex":2,"clientId":"queue-tools"}
HTTP 200
[Captures]
one: jsonpath "$.window.songs[0].song.id"
two: jsonpath "$.window.songs[1].song.id"
three: jsonpath "$.window.songs[2].song.id"

POST {{base_url}}/api/queue/playlist
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","name":"Shuffled","scope":"entire"}
HTTP 200
[Captures]
shuffled: jsonpath "$.playlistId"
[Asserts]
jsonpath "$.matchedCount" == 3

GET {{base_url}}/api/playlists/{{shuffled}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries[0].song.id" == "{{one}}"
jsonpath "$.entries[1].song.id" == "{{two}}"
jsonpath "$.entries[2].song.id" == "{{three}}"

# Direct full-library shuffle and later windows share one seeded order.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","shuffle":true,"clientId":"queue-tools"}
HTTP 200
[Captures]
anchor: jsonpath "$.window.songs[0].song.id"
second: jsonpath "$.window.songs[1].song.id"
[Asserts]
jsonpath "$.totalCount" == {{count}}

GET {{base_url}}/api/queue/current-window?radius=5&sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.songs[0].song.id" == "{{anchor}}"
jsonpath "$.window.songs[1].song.id" == "{{second}}"

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":true,"positionMs":1234}
HTTP 200

GET {{base_url}}/api/queue/current-window?radius=5&sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.currentIndex" == 0
jsonpath "$.window.songs[0].song.id" == "{{anchor}}"
jsonpath "$.totalCount" == {{count}}
jsonpath "$.positionMs" == 1234

# A live shuffle must keep applying visibility changes on every page.
PUT {{base_url}}/api/songs/{{second}}/disabled
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"disabled":true}
HTTP 200

GET {{base_url}}/api/queue/current-window?radius=5&sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" < {{count}}
jsonpath "$.window.songs[0].song.id" == "{{anchor}}"
jsonpath "$.window.songs[*].song.id" not contains "{{second}}"

# Distant jumps can request the authoritative page with their position edit.
POST {{base_url}}/api/queue/position?radius=1
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"queue-tools","currentIndex":2,"positionMs":0}
HTTP 200
[Captures]
jumped: jsonpath "$.queue.window.songs[1].song.id"
[Asserts]
jsonpath "$.newIndex" == 2
jsonpath "$.queue.currentIndex" == 2
jsonpath "$.queue.window.offset" == 1
jsonpath "$.queue.isShuffled" == true

GET {{base_url}}/api/queue/current-window?radius=1&sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.songs[1].song.id" == "{{jumped}}"

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"queue-tools","currentIndex":2,"positionMs":500}
HTTP 200
[Asserts]
jsonpath "$.queue" not exists
