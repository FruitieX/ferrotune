# @requires_fixtures
# @requires_scan
# @copy_fixtures
# @readonly_tags: false

GET {{base_url}}/api/songs/example/lyrics
HTTP 401

GET {{base_url}}/api/search?query=First%20Song&songCount=1
Authorization: Basic {{auth_basic}}
HTTP 200
[Captures]
song: jsonpath "$.searchResult.song[0].id"

GET {{base_url}}/api/songs/{{song}}/lyrics
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
header "Cache-Control" == "private, no-store"
jsonpath "$.sources" count == 0
jsonpath "$.lookup" == null

POST {{base_url}}/api/songs/{{song}}/lyrics/lookup
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"consent":true,"metadata":{"artist":"Sam","title":"Test","album":"One","duration":10}}
HTTP 403

PATCH {{base_url}}/api/tagger/batch-tags
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"updates":[{"songId":"{{song}}","set":[{"key":"LYRICS","value":"[00:02.05]One\n[00:05]Two"}]}]}
HTTP 200
[Asserts]
jsonpath "$.updatedCount" == 1

GET {{base_url}}/api/songs/{{song}}/lyrics
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.sources[0].source" == "embedded"
jsonpath "$.sources[0].lines[0].startMs" == 2050
jsonpath "$.sources[0].lines[1].text" == "Two"

PUT {{base_url}}/api/config
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"readonlyTags":true}
HTTP 200

POST {{base_url}}/api/tagger/session/save
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"trackIds":["{{song}}"]}
HTTP 403

POST {{base_url}}/api/tagger/session/save-stream
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"trackIds":["{{song}}"]}
HTTP 403

GET {{base_url}}/api/songs/{{song}}/lyrics
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$.sources[0].lines[1].text" == "Two"

PUT {{base_url}}/api/config
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"readonlyTags":false}
HTTP 200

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

GET {{base_url}}/api/songs/{{song}}/lyrics
Authorization: Basic {{auth_basic}}
HTTP 404

PATCH {{base_url}}/api/songs/{{song}}/tags
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"delete":["LYRICS"]}
HTTP 404

POST {{base_url}}/api/tagger/stage-library
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"songIds":["{{song}}"]}
HTTP 404
