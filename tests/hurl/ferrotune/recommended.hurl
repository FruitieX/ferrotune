# @requires_fixtures
# @requires_scan

GET {{base_url}}/api/search?query=Second%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
second: jsonpath "$.searchResult.song[0].id"
album: jsonpath "$.searchResult.song[0].albumId"
artist: jsonpath "$.searchResult.song[0].artistId"

POST {{base_url}}/api/star
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"id":["{{second}}"]}
HTTP 204

GET {{base_url}}/api/search?query=*&songSort=recommended&albumSort=recommended&artistSort=recommended&songCount=1&artistCount=1&albumCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.searchResult.song[0].id" == "{{second}}"
jsonpath "$.searchResult.album[0].id" == "{{album}}"
jsonpath "$.searchResult.artist[0].id" == "{{artist}}"

GET {{base_url}}/api/search?query=First&songSort=recommended&artistSort=recommended&albumSort=recommended
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.searchResult.song[0].title" == "First Song"

POST {{base_url}}/api/sessions
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"clientName":"test","clientId":"rec-test"}
HTTP 200
[Captures]
session: jsonpath "$.id"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"library","sort":{"field":"recommended","direction":"asc"},"startIndex":0,"shuffle":false}
HTTP 200
[Asserts]
jsonpath "$.window.songs[0].song.id" == "{{second}}"

POST {{base_url}}/api/queue/start
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"sessionId":"{{session}}","sourceType":"album","sourceId":"{{album}}","startIndex":1,"startSongId":"{{second}}","shuffle":false}
HTTP 200
[Asserts]
jsonpath "$.currentIndex" == 1
jsonpath "$.window.songs[0].song.title" == "First Song"
jsonpath "$.window.songs[1].song.id" == "{{second}}"

# A recent listen promotes a song even if another song was favorited.
GET {{base_url}}/api/search?query=First%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
first: jsonpath "$.searchResult.song[0].id"

POST {{base_url}}/api/listening
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songId":"{{first}}","durationSeconds":60}
HTTP 200

GET {{base_url}}/api/search?query=*&songSort=recommended&songCount=1&artistCount=0&albumCount=0
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.searchResult.song[0].id" == "{{first}}"

GET {{base_url}}/api/search?query=*&songSort=recommended&songCount=1&songOffset=1&artistCount=0&albumCount=0
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.searchResult.song[0].id" == "{{second}}"
