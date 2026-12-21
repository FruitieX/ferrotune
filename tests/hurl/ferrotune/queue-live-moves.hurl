# @requires_fixtures
# @requires_scan
GET {{base_url}}/api/songs/random?size=5
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
a: jsonpath "$.song[0].id"
b: jsonpath "$.song[1].id"
c: jsonpath "$.song[2].id"
d: jsonpath "$.song[3].id"
e: jsonpath "$.song[4].id"

POST {{base_url}}/api/sessions
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"clientName":"Live moves","clientId":"moves"}
HTTP 200
[Captures]
session: jsonpath "$.id"

POST {{base_url}}/api/playlists
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"name":"Live moves","entries":[{"songId":"{{a}}"},{"songId":"{{b}}"},{"songId":"{{c}}"},{"songId":"{{d}}"},{"songId":"{{b}}"}]}
HTTP 200
[Captures]
playlist: jsonpath "$.playlistId"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","sourceType":"playlist","sourceId":"{{playlist}}"}
HTTP 200
[Captures]
original: jsonpath "$.window.songs[1].sourceEntryId"
duplicate: jsonpath "$.window.songs[4].sourceEntryId"

# Only the second B moves, before C.
POST {{base_url}}/api/queue/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","fromPosition":4,"toPosition":2}
HTTP 200

GET {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries[4].entryId" == "{{duplicate}}"
jsonpath "$.entries[2].song.id" == "{{c}}"

POST {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{e}}"]}
HTTP 204

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs[1].sourceEntryId" == "{{original}}"
jsonpath "$.window.songs[2].sourceEntryId" == "{{duplicate}}"
jsonpath "$.window.songs[3].song.id" == "{{c}}"
jsonpath "$.window.songs[5].song.id" == "{{e}}"

# Removing C leaves the second B immediately after the first.
DELETE {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"indexes":[2]}
HTTP 204

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[2].sourceEntryId" == "{{duplicate}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"

# Shuffled moves affect only this shuffle. Unshuffle recovers the source move.
POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":true}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
shuffled: jsonpath "$.window.songs[2].sourceEntryId"

POST {{base_url}}/api/queue/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","fromPosition":2,"toPosition":4}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.songs[4].sourceEntryId" == "{{shuffled}}"

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.window.songs[2].sourceEntryId" == "{{duplicate}}"

# Removed entries cannot be resurrected by their old move.
DELETE {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"indexes":[3]}
HTTP 204

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[1].sourceEntryId" == "{{original}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"

# A promoted row appears once, including after playing it commits the history.
POST {{base_url}}/api/queue/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","fromPosition":3,"toPosition":1}
HTTP 200
[Asserts]
jsonpath "$.upNextCount" == 1

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[1].song.id" == "{{e}}"
jsonpath "$.window.songs[1].origin" == "upNext"

POST {{base_url}}/api/queue/position?radius=10
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","currentIndex":1,"positionMs":0}
HTTP 200
[Asserts]
jsonpath "$.queue.totalCount" == 4
jsonpath "$.queue.upNextCount" == 0
jsonpath "$.queue.window.songs[1].song.id" == "{{e}}"
jsonpath "$.queue.window.songs[2].song.id" == "{{b}}"

# If a moved playing row disappears, clamp to the new last song and reset elapsed time.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","sourceType":"playlist","sourceId":"{{playlist}}"}
HTTP 200

POST {{base_url}}/api/queue/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","fromPosition":0,"toPosition":3}
HTTP 200
[Asserts]
jsonpath "$.newIndex" == 3

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","currentIndex":3,"positionMs":1500}
HTTP 200

DELETE {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"indexes":[0]}
HTTP 204

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.currentIndex" == 2
jsonpath "$.positionMs" == 0
jsonpath "$.window.songs[1].song.id" == "{{e}}"

# A shuffled move followed by promotion must preserve the displayed order exactly.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","sourceType":"library","shuffle":true}
HTTP 200
[Captures]
head: jsonpath "$.window.songs[0].song.id"
first: jsonpath "$.window.songs[1].song.id"
second: jsonpath "$.window.songs[2].song.id"
third: jsonpath "$.window.songs[3].song.id"
fourth: jsonpath "$.window.songs[4].song.id"

POST {{base_url}}/api/queue/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","fromPosition":2,"toPosition":4}
HTTP 200

POST {{base_url}}/api/queue/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","fromPosition":3,"toPosition":1}
HTTP 200

POST {{base_url}}/api/queue/position?radius=5
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","currentIndex":1,"positionMs":0}
HTTP 200
[Asserts]
jsonpath "$.queue.upNextCount" == 0
jsonpath "$.queue.window.songs[0].song.id" == "{{head}}"
jsonpath "$.queue.window.songs[1].song.id" == "{{fourth}}"
jsonpath "$.queue.window.songs[2].song.id" == "{{first}}"
jsonpath "$.queue.window.songs[3].song.id" == "{{third}}"
jsonpath "$.queue.window.songs[4].song.id" == "{{second}}"

# Queue removals are local too. An addition to the playlist survives undo.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","sourceType":"playlist","sourceId":"{{playlist}}"}
HTTP 200
[Captures]
lastEntry: jsonpath "$.window.songs[2].sourceEntryId"

DELETE {{base_url}}/api/queue/1?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
undo: jsonpath "$.undoToken"

POST {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{c}}"]}
HTTP 204

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.window.songs[1].song.id" == "{{e}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{undo}}"}
HTTP 204

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[1].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{c}}"

# The playing queue-only pick follows the insertion point across playlist edits.
POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{a}}"],"position":"next"}
HTTP 200

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"moves","currentIndex":1,"positionMs":1500}
HTTP 200

POST {{base_url}}/api/playlists/{{playlist}}/move-entry
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"entryId":"{{lastEntry}}","toPosition":0}
HTTP 204

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=10
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.currentIndex" == 2
jsonpath "$.positionMs" == 1500
jsonpath "$.window.songs[0].song.id" == "{{e}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{a}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"

GET {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.entries" count == 4
jsonpath "$.entries[0].song.id" == "{{e}}"
jsonpath "$.entries[1].song.id" == "{{b}}"
jsonpath "$.entries[2].song.id" == "{{d}}"
jsonpath "$.entries[3].song.id" == "{{c}}"
