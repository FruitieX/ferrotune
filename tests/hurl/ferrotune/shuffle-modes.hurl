# @requires_fixtures
# @requires_scan
# Shuffle modes and songs excluded from shuffle, for live and stored queues.

GET {{base_url}}/api/songs/random?size=6
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
a: jsonpath "$.song[0].id"
b: jsonpath "$.song[1].id"
c: jsonpath "$.song[2].id"
d: jsonpath "$.song[3].id"
e: jsonpath "$.song[4].id"
f: jsonpath "$.song[5].id"

POST {{base_url}}/api/sessions
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"clientName":"Shuffle modes","clientId":"modes"}
HTTP 200
[Captures]
session: jsonpath "$.id"

POST {{base_url}}/api/playlists
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"name":"Shuffle modes","entries":[{"songId":"{{a}}"},{"songId":"{{b}}"},{"songId":"{{c}}"},{"songId":"{{d}}"},{"songId":"{{e}}"}]}
HTTP 200
[Captures]
playlist: jsonpath "$.playlistId"

PUT {{base_url}}/api/preferences/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value": {"mode": "drift", "driftLooseness": 0, "driftDetours": 0}}
HTTP 200

# Drift without looseness or detours is the list itself (live queue).
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.isShuffled" == true
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"

# From a chosen song it wraps around.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true,"startIndex":3,"startSongId":"{{d}}"}
HTTP 200
[Asserts]
jsonpath "$.window.songs[0].song.id" == "{{d}}"
jsonpath "$.window.songs[1].song.id" == "{{e}}"
jsonpath "$.window.songs[2].song.id" == "{{a}}"
jsonpath "$.window.songs[3].song.id" == "{{b}}"
jsonpath "$.window.songs[4].song.id" == "{{c}}"

PUT {{base_url}}/api/songs/{{b}}/shuffle-exclude
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"excluded":true}
HTTP 200

# Without shuffle an excluded song plays as usual.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","startIndex":3,"startSongId":"{{d}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":true}
HTTP 200

# Shuffled, it is left out.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{d}}"
jsonpath "$.window.songs[1].song.id" == "{{e}}"
jsonpath "$.window.songs[2].song.id" == "{{a}}"
jsonpath "$.window.songs[3].song.id" == "{{c}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

# Turning shuffle off brings it back.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 3

# It still plays when picked.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true,"startIndex":1,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{b}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.window.songs[4].song.id" == "{{a}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Captures]
instance: jsonpath "$.window.songs[0].entryId"
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":3,"positionMs":0}
HTTP 200

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":0,"positionMs":0,"reshuffle":true}
HTTP 200

# Repeat-all shuffles again.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{b}}"],"position":"next"}
HTTP 200

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":1,"positionMs":0}
HTTP 200

# Queued by hand it plays, and stays in the history.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 1

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200

DELETE {{base_url}}/api/queue/1?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200

# Editing a shuffled queue keeps excluded songs out.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{d}}"
jsonpath "$.window.songs[2].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

# Only the removed song stays gone.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Captures]
first: jsonpath "$.window.songs[0].song.id"

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
live: jsonpath "$.source.instanceId"
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":3,"positionMs":0}
HTTP 200

PUT {{base_url}}/api/preferences/endless-autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value":true}
HTTP 200

# Autoplay continues after the last shuffled song.
POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","instanceId":"{{live}}","currentIndex":3,"songId":"{{e}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" == 1
jsonpath "$.newIndex" == 4

PUT {{base_url}}/api/preferences/endless-autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value":false}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
pick: jsonpath "$.window.songs[4].song.id"
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.currentIndex" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.window.songs[5].song.id" == "{{pick}}"
jsonpath "$.currentIndex" == 5

PUT {{base_url}}/api/songs/{{b}}/shuffle-exclude
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"excluded":false}
HTTP 200

# Drift without looseness or detours is the list itself (stored queue).
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.isShuffled" == true
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"

# From a chosen song it wraps around.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true,"startIndex":3,"startSongId":"{{d}}"}
HTTP 200
[Asserts]
jsonpath "$.window.songs[0].song.id" == "{{d}}"
jsonpath "$.window.songs[1].song.id" == "{{e}}"
jsonpath "$.window.songs[2].song.id" == "{{a}}"
jsonpath "$.window.songs[3].song.id" == "{{b}}"
jsonpath "$.window.songs[4].song.id" == "{{c}}"

PUT {{base_url}}/api/songs/{{b}}/shuffle-exclude
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"excluded":true}
HTTP 200

# Without shuffle an excluded song plays as usual.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"startIndex":3,"startSongId":"{{d}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":true}
HTTP 200

# Shuffled, it is left out.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{d}}"
jsonpath "$.window.songs[1].song.id" == "{{e}}"
jsonpath "$.window.songs[2].song.id" == "{{a}}"
jsonpath "$.window.songs[3].song.id" == "{{c}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

# Turning shuffle off brings it back.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 3

# It still plays when picked.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true,"startIndex":1,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{b}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.window.songs[4].song.id" == "{{a}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200
[Captures]
instance: jsonpath "$.window.songs[0].entryId"
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":3,"positionMs":0}
HTTP 200

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":0,"positionMs":0,"reshuffle":true}
HTTP 200

# Repeat-all shuffles again.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/add
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","songIds":["{{b}}"],"position":"next"}
HTTP 200

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":1,"positionMs":0}
HTTP 200

# Queued by hand it plays, and stays in the history.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 1

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200

DELETE {{base_url}}/api/queue/1?sessionId={{session}}
Authorization: Basic {{auth_basic}}
HTTP 200

# Editing a shuffled queue keeps excluded songs out.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 3
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{d}}"
jsonpath "$.window.songs[2].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

# Only the removed song stays gone.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200
[Captures]
first: jsonpath "$.window.songs[0].song.id"

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
live: jsonpath "$.source.instanceId"
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":3,"positionMs":0}
HTTP 200

PUT {{base_url}}/api/preferences/endless-autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value":true}
HTTP 200

# Autoplay continues after the last shuffled song.
POST {{base_url}}/api/queue/autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","instanceId":"{{live}}","currentIndex":3,"songId":"{{e}}"}
HTTP 200
[Asserts]
jsonpath "$.addedCount" == 1
jsonpath "$.newIndex" == 4

PUT {{base_url}}/api/preferences/endless-autoplay
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value":false}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
pick: jsonpath "$.window.songs[4].song.id"
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.currentIndex" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{c}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"

POST {{base_url}}/api/queue/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","enabled":false}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.window.songs[5].song.id" == "{{pick}}"
jsonpath "$.currentIndex" == 5

PUT {{base_url}}/api/songs/{{b}}/shuffle-exclude
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"excluded":false}
HTTP 200

POST {{base_url}}/api/shuffle-excludes/bulk
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"excluded":true}
HTTP 200

# A list of nothing but excluded songs still plays.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 0

POST {{base_url}}/api/shuffle-excludes/bulk
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"excluded":false}
HTTP 200

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200

POST {{base_url}}/api/queue/position
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":2,"positionMs":1500}
HTTP 200

PUT {{base_url}}/api/songs/{{c}}/shuffle-exclude
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"excluded":true}
HTTP 200

# Excluding the playing song does not interrupt it.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{c}}"
jsonpath "$.window.songs[3].song.id" == "{{d}}"
jsonpath "$.window.songs[4].song.id" == "{{e}}"
jsonpath "$.positionMs" == 1500
jsonpath "$.currentIndex" == 2

POST {{base_url}}/api/queue/position?radius=20
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","currentIndex":3,"positionMs":0}
HTTP 200

# It leaves once playback moves on.
GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 4
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[1].song.id" == "{{b}}"
jsonpath "$.window.songs[2].song.id" == "{{d}}"
jsonpath "$.window.songs[3].song.id" == "{{e}}"
jsonpath "$.currentIndex" == 2

PUT {{base_url}}/api/songs/{{c}}/shuffle-exclude
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"excluded":false}
HTTP 200

# Heard: E longest ago, then C, then A. B and D never.
POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{a}}","durationSeconds":5,"startedAt":1750000200000}
HTTP 200

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{c}}","durationSeconds":5,"startedAt":1750000100000}
HTTP 200

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{e}}","durationSeconds":5,"startedAt":1750000000000}
HTTP 200

PUT {{base_url}}/api/preferences/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value": {"mode": "rediscover", "rediscoverStrength": 100}}
HTTP 200

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.window.songs[2].song.id" == "{{e}}"
jsonpath "$.window.songs[3].song.id" == "{{c}}"
jsonpath "$.window.songs[4].song.id" == "{{a}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.window.songs[2].song.id" == "{{e}}"
jsonpath "$.window.songs[3].song.id" == "{{c}}"
jsonpath "$.window.songs[4].song.id" == "{{a}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true,"startSongId":"{{a}}"}
HTTP 200

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{e}}","durationSeconds":9,"startedAt":1750000900000}
HTTP 200

# Neither listening nor the setting moves songs of a running shuffle.
POST {{base_url}}/api/playlists/{{playlist}}/songs
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{f}}"]}
HTTP 204

PUT {{base_url}}/api/preferences/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value": {"mode": "spread"}}
HTTP 200

GET {{base_url}}/api/queue/current-window?sessionId={{session}}&radius=20
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.currentIndex" == 0
jsonpath "$.window.songs[0].song.id" == "{{a}}"
jsonpath "$.window.songs[*].song.id" contains "{{f}}"

PUT {{base_url}}/api/preferences/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value": {"mode": "spread"}}
HTTP 200

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs" count == 6
jsonpath "$.window.songs[0].song.id" == "{{b}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs" count == 6

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs" count == 5
jsonpath "$.window.songs[0].song.id" == "{{b}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs" count == 5

PUT {{base_url}}/api/preferences/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value": {"mode": "smooth"}}
HTTP 200

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs" count == 6
jsonpath "$.window.songs[0].song.id" == "{{b}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs" count == 6

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs" count == 5
jsonpath "$.window.songs[0].song.id" == "{{b}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs" count == 5

PUT {{base_url}}/api/preferences/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value": {"mode": "random"}}
HTTP 200

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs" count == 6
jsonpath "$.window.songs[0].song.id" == "{{b}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"playlist","sourceId":"{{playlist}}","shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 6
jsonpath "$.window.songs" count == 6

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true,"startSongId":"{{b}}"}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs" count == 5
jsonpath "$.window.songs[0].song.id" == "{{b}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"other","songIds":["{{a}}","{{b}}","{{c}}","{{d}}","{{e}}"],"shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.totalCount" == 5
jsonpath "$.window.songs" count == 5

PUT {{base_url}}/api/preferences/shuffle
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"value": {"mode": "nonsense"}}
HTTP 200

# An unknown mode is plain random.
POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"modes","sourceType":"library","shuffle":true}
HTTP 200
[Asserts]
jsonpath "$.isShuffled" == true
jsonpath "$.totalCount" >= 6
