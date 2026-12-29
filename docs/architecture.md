# 架构
单包 Cargo workspace。src/cli 管生命周期，config 校验，storage 持久化，binding 做命令和认证，qq 处理令牌、回调和网关，bridge 入站，action 出站，cq 与 media 编解码，transport 连接下游，web 嵌入前端。

每实例 8 个会话散列队列，各容量 64；每后端 128 项广播环，过慢连接会断开。SQLite BEGIN IMMEDIATE 保护占号和验证，UPDATE RETURNING 原子预留回复序号。开启内容保存会显著增加磁盘和隐私风险。
