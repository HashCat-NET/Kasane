# 配置
以 [完整模板](../config.example.toml) 为准。未知键报错，环境变量名只用于对应凭据，不做通用字符串插值。路径相对工作目录。每个监听器使用独立 IP:端口。SIGHUP 仅刷新 identity.prompt，其他变更重启生效。

bots.mode 覆盖全局，group_modes 的数字群号字符串覆盖实例，groups 映射群 OpenID 到管理员指定号。self_id 省略或 0 时派生。identity.whitelist 是虚拟号。messages 配置位于 [message]；format=array/string，mention=strip/at/keep，unsupported=reject/ignore/fallback_text。record_content 默认关闭。

backends 的 events 按 post_type 过滤；groups、deny_groups、users 为数字列表，空列表不限制。allow_actions、allow_send 默认 true，allow_manage、verified_only 默认 false。headers 是反向 WS 附加头；retries 是 HTTP POST 额外尝试次数。
