# OneBot v11
反向 WS 使用 Universal、X-Self-ID 和 Bearer；正向 WS 路由默认 /ws、/ws/api、/ws/event，HTTP 为 POST /动作名，正文是参数对象。优先用 Authorization: Bearer，不要将令牌写进 URL 日志。HTTP POST secret_env 用于原始正文的 X-Signature: sha1=...。Quick Operation 处理 reply、auto_escape。

支持数组和 CQ 字符串。reply.id 用作被动目标，并不保证客户端展示引用。qq.markdown、qq.keyboard 的 data 是相应 QQ 字段的对象。@ 输出使用 Markdown，需相应权限。单次仅一个媒体；base64:// 或公网 IPv4 URL，禁用本地文件、代理和跳转，最多 5000000 字节。
