# @requires_fixtures
# @requires_scan

GET {{base_url}}/api/home/rediscover
HTTP 401

GET {{base_url}}/api/home/rediscover?sections=invalid
Authorization: Basic {{auth_basic}}
HTTP 400

GET {{base_url}}/api/search?query=First%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
first: jsonpath "$.searchResult.song[0].id"
album: jsonpath "$.searchResult.song[0].albumId"

GET {{base_url}}/api/search?query=Second%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
second: jsonpath "$.searchResult.song[0].id"

POST {{base_url}}/api/scrobbles
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"id":"{{first}}","time":1577836800000,"submission":true}
HTTP 204

GET {{base_url}}/api/home/rediscover
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.sections" count == 8
jsonpath "$.sections[1].albums[0].id" == "{{album}}"
jsonpath "$.sections[5].songs[*].id" contains "{{first}}"

POST {{base_url}}/api/star
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"id":["{{second}}"]}
HTTP 204

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{first}}","durationSeconds":60}
HTTP 200

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{first}}","durationSeconds":60}
HTTP 200

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{first}}","durationSeconds":60}
HTTP 200

GET {{base_url}}/api/home/rediscover?sections=hiddenGems,deepCuts,heavyRotation,finishAlbum,neverPlayed,neverPlayed
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.sections" count == 5
jsonpath "$.sections[0].songs[0].id" == "{{second}}"
jsonpath "$.sections[1].songs[*].id" contains "{{second}}"
jsonpath "$.sections[2].songs[0].id" == "{{first}}"
jsonpath "$.sections[3].songs[0].id" == "{{second}}"
jsonpath "$.sections[4].songs[*].id" not contains "{{first}}"

POST {{base_url}}/api/sessions
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"clientId":"rediscover","clientName":"Home"}
HTTP 200
[Captures]
session: jsonpath "$.id"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","clientId":"rediscover","sourceType":"rediscover","sourceId":"finishAlbum"}
HTTP 200
[Asserts]
jsonpath "$.window.songs[0].song.id" == "{{second}}"

PUT {{base_url}}/api/songs/{{second}}/disabled
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"disabled":true}
HTTP 200

GET {{base_url}}/api/home/rediscover?sections=hiddenGems
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.sections[0].songs" count == 0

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

GET {{base_url}}/api/home/rediscover?sections=heavyRotation,neverPlayed
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.sections[0].songs" count == 0
jsonpath "$.sections[1].songs" count == 0
