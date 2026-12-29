# 身份与迁移
外部键为 AppID、场景、群标识及用户标识。内部 people.id 不可变，虚拟号由数据库内的密钥派生并通过 claims 排他占用。不同场景即使字面相同也不自动合并。暂不自动关联 union_openid。群号独立派生；手工指定不是官方返回的 QQ 群号。

kasane identity list；inspect ID、bind ID QQ、approve ID、unbind ID、migrate ID 均使用内部 ID。migrate 重分虚拟号，旧号保留占用，不会释放给其他身份。迁移前备份，并自行同步下游。
