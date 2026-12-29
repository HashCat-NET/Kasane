# 官方接入
[Token](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html) 使用 api.bot.qq.com，凭据不下发至 OneBot。按实例合并刷新。使用 [Webhook](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/webhook.html) 时保留原始请求体与 X-Signature-* 头，保持时钟准确；1 MiB 上限，5 分钟偏差。入队即确认，不是持久消息队列，进程崩溃可能丢失已确认事件。

[WebSocket](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html) 使用 /gateway/bot、单分片、1<<25，具体事件取决于后台授权。[消息规则](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)：服务仅用被动上下文，默认 300 秒，单聊最多 4 次、群 5 次；即使账号可用更多次数也不自动扩大。失败不重发。
