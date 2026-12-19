# @requires_fixtures
# @requires_scan

GET {{base_url}}/api/songs/random?size=3
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
a: jsonpath "$.song[0].id"
b: jsonpath "$.song[1].id"
c: jsonpath "$.song[2].id"

POST {{base_url}}/api/sessions
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"clientName":"test","clientId":"owner"}
HTTP 200
[Captures]
session: jsonpath "$.id"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","songIds":["{{a}}","{{b}}"],"clientId":"owner"}
HTTP 200

POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{c}}"],"position":"next"}
HTTP 200

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
targetEntry: jsonpath "$.window.songs[2].entryId"

# A stale swipe must not remove the Up Next song now at that position.
DELETE {{base_url}}/api/queue/1?sessionId={{session}}&entryId={{targetEntry}}
Authorization: Basic {{auth_basic}}
HTTP 400

DELETE {{base_url}}/api/queue/2?sessionId={{session}}&entryId={{targetEntry}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
remove: jsonpath "$.undoToken"

# A rejected replacement cannot consume the previous undo.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","songIds":[],"clientId":"owner"}
HTTP 404

# Dropping the current track inside its own Up Next block previews "No change".
# This must leave the previous removal recoverable.
POST {{base_url}}/api/queue/move
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","fromPosition":0,"toPosition":1}
HTTP 200
[Asserts]
jsonpath "$.newIndex" == 0

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"owner","currentIndex":0,"positionMs":1234}
HTTP 200

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{remove}}"}
HTTP 204

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.upNextCount" == 1
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[1].origin" == "upNext"
jsonpath "$.window.songs[2].song.id" == "{{b}}"
jsonpath "$.positionMs" == 1234

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{remove}}"}
HTTP 400

DELETE {{base_url}}/api/queue/up-next?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
upcoming: jsonpath "$.undoToken"

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{upcoming}}"}
HTTP 204

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.upNextCount" == 1
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[1].origin" == "upNext"
jsonpath "$.window.songs[2].song.id" == "{{b}}"

DELETE {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
clear: jsonpath "$.undoToken"

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{clear}}"}
HTTP 204

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.upNextCount" == 1
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[1].origin" == "upNext"
jsonpath "$.window.songs[2].song.id" == "{{b}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","clientId":"owner"}
HTTP 200
[Captures]
replace: jsonpath "$.undoToken"

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{clear}}"}
HTTP 400

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{replace}}"}
HTTP 204

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.upNextCount" == 1
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[1].origin" == "upNext"
jsonpath "$.window.songs[2].song.id" == "{{b}}"

DELETE {{base_url}}/api/queue/1?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
obsolete: jsonpath "$.undoToken"

POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{c}}"],"position":"end"}
HTTP 200

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{obsolete}}"}
HTTP 400

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.upNextCount" == 1
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[1].origin" == "upNext"
jsonpath "$.window.songs[2].song.id" == "{{b}}"

# A track change supersedes undo even with no other structural edits.
DELETE {{base_url}}/api/queue/1?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
advanced: jsonpath "$.undoToken"

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"owner","currentIndex":1,"positionMs":2345}
HTTP 200

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{advanced}}"}
HTTP 400

# Clearing and undoing a shuffled live queue preserves its instance and order.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","shuffle":true,"clientId":"owner"}
HTTP 200
[Captures]
instance: jsonpath "$.source.instanceId"
first: jsonpath "$.window.songs[0].song.id"
second: jsonpath "$.window.songs[1].song.id"

DELETE {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
live: jsonpath "$.undoToken"

POST {{base_url}}/api/queue/undo
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","token":"{{live}}"}
HTTP 204

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.isShuffled" == true
jsonpath "$.source.instanceId" == "{{instance}}"
jsonpath "$.window.songs[0].song.id" == "{{first}}"
jsonpath "$.window.songs[1].song.id" == "{{second}}"

# A swipe from a shuffled live list checks the display key before materialization.
GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
liveEntry: jsonpath "$.window.songs[1].entryId"

DELETE {{base_url}}/api/queue/1?sessionId={{session}}&entryId={{liveEntry}}
Authorization: Basic {{auth_basic}}
HTTP 200

GET {{base_url}}/api/queue?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
storedEntry: jsonpath "$.window.songs[1].entryId"
[Asserts]
jsonpath "$.window.songs[0].song.id" == "{{first}}"
jsonpath "$.window.songs[*].song.id" not contains "{{second}}"

DELETE {{base_url}}/api/queue/1?sessionId={{session}}&entryId={{storedEntry}}
Authorization: Basic {{auth_basic}}
HTTP 200
