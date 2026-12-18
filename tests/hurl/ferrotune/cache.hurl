GET {{base_url}}/api/admin/cache
HTTP 401

DELETE {{base_url}}/api/admin/cache/artwork
HTTP 401

GET {{base_url}}/api/admin/cache
Authorization: Basic {{auth_basic}}
HTTP 200
[Asserts]
jsonpath "$[0].kind" == "transcodes"
jsonpath "$[0].limitBytes" isInteger
jsonpath "$[0].protected" isInteger
jsonpath "$[1].kind" == "artwork"
jsonpath "$[1].bytes" isInteger

DELETE {{base_url}}/api/admin/cache/database
Authorization: Basic {{auth_basic}}
HTTP 400
