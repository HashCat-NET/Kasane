# OneBot v11 兼容矩阵

|动作或事件|范围|
|---|---|
|get_login_info / get_version_info|本地配置与版本|
|get_status|部分：连接及令牌状态，不保证公网回调可达|
|send_msg / send_group_msg / send_private_msg|部分：有权限且有上下文；文本、at、单媒体、Markdown、键盘|
|get_msg|本地缓存，需 record_content=true，受 TTL 和后端范围限制|
|delete_msg|仅本后端发出的消息，需要 allow_manage 及官方授权|
|get_group_list / get_group_info|本地映射；info 的 no_cache=true 请求官方群信息|
|get_friend_list / get_stranger_info / get_group_member_info / get_group_member_list|仅观察到的身份，不是完整关系或官方名单|
|can_send_image / can_send_record|本地能力，不保证官方接受格式|
|get_image / get_record|未实现本地文件导出、转码|
|set_group_kick / set_group_ban|需 allow_manage 与官方授权；不支持拒绝再次加群、修改已有禁言时间|
|set_group_whole_ban / set_group_name / set_group_card / set_group_leave / set_group_admin / set_group_special_title / set_group_anonymous_ban / set_group_anonymous|未接入|
|get_forward_msg / send_like / set_friend_add_request / set_group_add_request / get_cookies / get_csrf_token / get_credentials / set_restart / clean_cache|未实现或不适用，返回 failed|
|message.private / message.group|部分：C2C、群 @、群全量；无频道、匿名群聊|
|meta_event.lifecycle / heartbeat|连接、心跳；无完整启停序列|
|friend_add / group_increase / group_decrease / group_admin|部分：依赖官方事件，未知操作者和原因不推断|
|group_recall / friend_recall / group_upload / group_ban / notify / request.friend / request.group|未转换|

不支持所有 CQ 段、任意主动发送、全量配置热重载、身份变更回调或所有平台构建。未列出的动作默认拒绝。
