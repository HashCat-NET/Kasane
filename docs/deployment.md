# 二进制部署
仅需 kasane。使用独立非特权账户、固定可写工作目录和受限凭据环境。Unix 建议 umask 077。不要并行运行两个使用同一 AppID 的服务。为日志配置 server.log_dir 后按日滚动，最多 14 个文件。SIGTERM 或 Ctrl+C 停止。

kasane db migrate 初始化或升级；db check 检查完整性、外键和迁移摘要。db backup 新文件名 创建快照。恢复限同版本且目标不存在；恢复到新路径，核对后再切换。备份包含真实身份、密钥、密码摘要、可选消息，须加密保管。
