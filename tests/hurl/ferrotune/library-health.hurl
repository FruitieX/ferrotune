# @requires_fixtures
# @requires_scan

GET {{base_url}}/api/library/health
HTTP 401

GET {{base_url}}/api/library/health
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$[0].songId" isString
jsonpath "$[0].folderId" isInteger
jsonpath "$[0].path" matches "^[^/]"

GET {{base_url}}/api/library/health?files=true
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$" isList

POST {{base_url}}/api/playlists
Authorization: Basic {{auth_basic}}
Content-Type: application/json
{"name":"Repair set","entries":[{"missing":{"title":"Lost track","artist":"Sam","raw":"Sam - Lost track"}}]}
HTTP 200
[Captures]
playlist: jsonpath "$.playlistId"

GET {{base_url}}/api/library/health
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$[?(@.kind == 'playlists')].playlistId" == "{{playlist}}"
jsonpath "$[?(@.kind == 'playlists')].path" == "Sam - Lost track"
