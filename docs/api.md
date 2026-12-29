# 接口
HTTP 示例：POST /get_login_info，Content-Type: application/json，Authorization: Bearer <令牌>，正文 {}。WS 发送 {"action":"get_login_info","params":{},"echo":[1]}。响应保留 echo 类型。

0 成功；1400 参数；1403 权限；1404 映射；1406 未记录正文；1409 冲突；1410 上下文或次数；1429 限流；1500 内部；1501 不支持；1502 上游错误；1504 连接失败。超时不等于发送失败，请勿盲目重发。

管理端 POST /login 提交 JSON password，POST /api 使用 Cookie 与 X-CSRF-Token，op=read/logout。变更使用 confirm=true。不要把管理路由转发到 QQ Webhook。
