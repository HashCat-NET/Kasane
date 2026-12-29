//! WebUI 配置文件读写与热重载事务模块。
//!
//! 使用 `toml_edit` 原地编辑 `config.toml`，保留注释与未编辑字段，并支持 Bot/后端增删改与群策略覆写。
//! SECURITY: 密钥、环境变量名、SMTP 账号、自定义头部及带凭据地址不进入前端快照；
//! 保存时校验乐观锁 `revision`、创建 `0600` 备份后原子替换，并阻止将现有凭据重定向到其他主机或协议。
use super::*;
use std::path::{Path, PathBuf};
use tokio::{fs, io::AsyncWriteExt};
use toml_edit::{Array, ArrayOfTables, DocumentMut, Item, Table, value};

/// 配置文件编辑器，序列化并发写入并记录是否存在待重启项。
pub struct Editor {
    path: PathBuf,
    writing: AtomicBool,
    restart_pending: AtomicBool,
}

/// 作用域守卫：写入流程结束或提前返回时复位 `writing` 并发标志。
struct Guard<'a>(&'a AtomicBool);
impl Drop for Guard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Relaxed)
    }
}

/// 按点分隔路径（支持数字下标访问数组表）查找可写 TOML 表。
fn section<'a>(doc: &'a mut DocumentMut, key: &str) -> Option<&'a mut Table> {
    let mut item = doc.as_item_mut();
    for part in key.split('.') {
        item = if let Ok(i) = part.parse::<usize>() {
            item.get_mut(i)?
        } else {
            item.get_mut(part)?
        };
    }
    item.as_table_mut()
}

/// 按点分隔路径查找并在缺失时逐级创建 TOML 子表（用于首次写入可选分区）。
fn ensure_table<'a>(doc: &'a mut DocumentMut, key: &str) -> Result<&'a mut Table> {
    let mut item = doc.as_item_mut();
    for part in key.split('.') {
        if let Ok(i) = part.parse::<usize>() {
            item = item.get_mut(i).ok_or(Fault::Invalid)?;
        } else {
            let tbl = item.as_table_mut().ok_or(Fault::Invalid)?;
            if !tbl.contains_key(part) {
                tbl.insert(part, Item::Table(Table::new()));
            }
            item = tbl.get_mut(part).ok_or(Fault::Invalid)?;
        }
    }
    item.as_table_mut().ok_or_else(|| Fault::Invalid.into())
}

/// 判断连接 URL 是否不含凭据、查询参数和片段且路径位于标准白名单内（可安全回显与编辑）。
fn is_safe_url(raw: &str) -> bool {
    reqwest::Url::parse(raw).is_ok_and(|u| {
        u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && matches!(u.path(), "/" | "/ws" | "/onebot/v11/ws" | "/onebot/v11/ws/")
    })
}

/// 生成前端展示用的安全 URL 预览；若包含查询参数或非标准路径则仅回显 `scheme://host[:port]/…`。
pub fn url_preview(raw: &str) -> (Option<String>, String, bool) {
    if raw.is_empty() {
        return (Some(String::new()), String::new(), false);
    }
    let Ok(u) = reqwest::Url::parse(raw) else {
        return (None, "invalid-url".into(), true);
    };
    let clean = is_safe_url(raw);
    let host = u.host_str().unwrap_or("—");
    let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
    if clean {
        (Some(raw.to_string()), raw.to_string(), false)
    } else {
        (None, format!("{}://{host}{port}/…", u.scheme()), true)
    }
}

/// 校验环境变量名是否符合大写 ASCII、数字和下划线约定。
fn env_var_valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name.bytes().enumerate().all(|(i, b)| {
            if i == 0 {
                b.is_ascii_uppercase() || b == b'_'
            } else {
                b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_'
            }
        })
}

/// 校验单行文本不超过 `max_len` 字节且不含换行或空字节。
fn valid_text(s: &str, max_len: usize) -> bool {
    s.len() <= max_len && !s.contains(['\r', '\n', '\0'])
}

/// 校验非空消息模板文本；仅在 `allow_newline` 为 `true` 时允许 `\n`。
fn valid_message_text(s: &str, max_len: usize, allow_newline: bool) -> bool {
    !s.trim().is_empty()
        && s.len() <= max_len
        && !s.contains(['\r', '\0'])
        && (allow_newline || !s.contains('\n'))
}

fn i64_array_item(vals: &[i64]) -> Item {
    let mut arr = Array::new();
    for v in vals {
        arr.push(*v);
    }
    value(arr)
}

fn str_array_item(vals: &[String]) -> Item {
    let mut arr = Array::new();
    for v in vals {
        arr.push(v.as_str());
    }
    value(arr)
}

fn parse_i64_vec(v: &Value) -> Result<Vec<i64>> {
    let arr = v.as_array().ok_or(Fault::Invalid)?;
    ensure!(arr.len() <= 512, Fault::Invalid);
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let n = item.as_i64().ok_or(Fault::Invalid)?;
        ensure!(n > 0, Fault::Invalid);
        if !out.contains(&n) {
            out.push(n);
        }
    }
    Ok(out)
}

fn parse_str_vec(v: &Value) -> Result<Vec<String>> {
    let arr = v.as_array().ok_or(Fault::Invalid)?;
    ensure!(arr.len() <= 64, Fault::Invalid);
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item.as_str().ok_or(Fault::Invalid)?.trim();
        ensure!(!s.is_empty() && valid_text(s, 64), Fault::Invalid);
        if !out.iter().any(|x| x == s) {
            out.push(s.to_string());
        }
    }
    Ok(out)
}

/// 只显示可安全回显的选项；私有地址、凭据、环境变量名及自定义路径留在配置文件中。
fn fields(c: &Config, doc: &mut DocumentMut) -> Value {
    let mut out = json!({});
    let mut add = |key: &str, title: &str, keys: &str, defaults: Value| {
        let Some(t) = section(doc, key) else { return };
        let mut map = defaults;
        for name in keys.split_whitespace() {
            let Some(it) = t.get(name) else { continue };
            if let Some(x) = it.as_str() {
                map[name] = json!(x)
            } else if let Some(x) = it.as_bool() {
                map[name] = json!(x)
            } else if let Some(x) = it.as_integer() {
                map[name] = json!(x)
            }
        }
        out[key] = json!({"title":title,"values":map});
    };
    for (name, keys) in [
        ("server", "json log_level"),
        ("database", "busy_timeout_ms"),
        (
            "identity",
            "mode verification allow_group_binding virtual_id_length group_id_length",
        ),
        (
            "identity.commands",
            "bind verify rebind unbind status help link",
        ),
        ("identity.prompt", "enabled message cooldown_seconds"),
        (
            "message",
            "format mention unsupported context_ttl_seconds max_replies message_cache_ttl_seconds record_content",
        ),
        (
            "media",
            "download_timeout_seconds max_download_bytes compress_enabled compress_threshold_bytes compress_level",
        ),
        (
            "verification",
            "code_length expire_seconds resend_interval_seconds max_attempts max_per_user_per_hour max_per_email_per_hour global_per_hour",
        ),
        ("smtp", "enabled host port"),
    ] {
        let base = if name == "identity" {
            json!({
                "allow_group_binding": c.identity.allow_group_binding,
                "protected_qq": c.identity.protected_qq,
                "reserved_ids": c.identity.reserved_ids,
                "whitelist": c.identity.whitelist,
            })
        } else if name == "media" {
            json!({
                "compress_enabled": c.media.compress_enabled,
                "compress_threshold_bytes": c.media.compress_threshold_bytes,
                "compress_level": c.media.compress_level,
            })
        } else {
            json!({})
        };
        add(name, name, keys, base)
    }
    for (i, b) in c.bots.iter().enumerate() {
        let k = format!("bots.{i}");
        add(
            &k,
            &b.id,
            "enabled app_id transport",
            json!({"mode":b.mode.as_deref().unwrap_or("inherit")}),
        );
        for (j, a) in b.backends.iter().enumerate() {
            let mut keys = "enabled";
            if matches!(a.r#type.as_str(), "ws_reverse" | "http_post")
                && a.headers.is_empty()
                && is_safe_url(&a.url)
            {
                keys = "enabled url";
            }
            let mut options = json!({
                "allow_actions": a.allow_actions,
                "allow_send": a.allow_send,
                "allow_manage": a.allow_manage,
                "verified_only": a.verified_only,
                "events": a.events,
                "groups": a.groups,
                "deny_groups": a.deny_groups,
                "users": a.users,
            });
            if a.r#type != "http" {
                options["heartbeat_interval_ms"] = json!(a.heartbeat_interval_ms)
            }
            if a.r#type == "ws_reverse" {
                options["reconnect_interval_ms"] = json!(a.reconnect_interval_ms)
            }
            if a.r#type == "http_post" {
                options["retries"] = json!(a.retries)
            }
            add(
                &format!("{k}.backends.{j}"),
                &format!("{} / {} · {}", b.id, a.id, a.r#type),
                keys,
                options,
            );
        }
    }
    out["identity.messages"] = json!({
        "title": "identity.messages",
        "values": c.identity.messages,
    });
    out
}

/// 生成供新版 WebUI 使用的结构化脱敏快照；不包含任何密钥值、环境变量名、SMTP 用户名或带凭据地址。
pub fn meta_snapshot(c: &Config) -> Value {
    let db_file = Path::new(&c.database.path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("kasane.db");
    let bots: Vec<Value> = c
        .bots
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let backends: Vec<Value> = b
                .backends
                .iter()
                .enumerate()
                .map(|(j, a)| {
                    let (clean_url, preview, redacted) = url_preview(&a.url);
                    json!({
                        "index": j,
                        "id": a.id,
                        "enabled": a.enabled,
                        "type": a.r#type,
                        "url": clean_url,
                        "url_preview": preview,
                        "url_redacted": redacted,
                        "listen": a.listen,
                        "path": a.path,
                        "heartbeat_interval_ms": a.heartbeat_interval_ms,
                        "reconnect_interval_ms": a.reconnect_interval_ms,
                        "retries": a.retries,
                        "allow_actions": a.allow_actions,
                        "allow_send": a.allow_send,
                        "allow_manage": a.allow_manage,
                        "verified_only": a.verified_only,
                        "events": a.events,
                        "groups": a.groups,
                        "deny_groups": a.deny_groups,
                        "users": a.users,
                        "token_configured": !a.access_token.is_empty() || !a.access_token_env.is_empty(),
                        "token_env_present": resolve_optional_secret(&a.access_token, &a.access_token_env).is_some(),
                        "hmac_configured": !a.secret.is_empty() || !a.secret_env.is_empty(),
                        "hmac_env_present": resolve_optional_secret(&a.secret, &a.secret_env).is_some(),
                        "headers_count": a.headers.len(),
                    })
                })
                .collect();
            json!({
                "index": i,
                "id": b.id,
                "enabled": b.enabled,
                "app_id": b.app_id,
                "self_id": b.self_id,
                "transport": b.transport,
                "mode": b.mode.as_deref().unwrap_or("inherit"),
                "credential_configured": !b.app_secret.is_empty() || !b.app_secret_env.is_empty(),
                "credential_env_present": resolve_optional_secret(&b.app_secret, &b.app_secret_env).is_some(),
                "webhook": b.webhook.as_ref().map(|h| json!({"listen": h.listen, "path": h.path})),
                "group_modes": b.group_modes,
                "groups": b.groups,
                "backends": backends,
            })
        })
        .collect();
    json!({
        "server": {
            "log_level": c.server.log_level,
            "json": c.server.json,
            "log_dir_configured": c.server.log_dir.as_deref().is_some_and(|s| !s.is_empty()),
        },
        "database": {
            "path_name": db_file,
            "busy_timeout_ms": c.database.busy_timeout_ms,
        },
        "identity": {
            "mode": c.identity.mode,
            "verification": c.identity.verification,
            "allow_group_binding": c.identity.allow_group_binding,
            "virtual_id_length": c.identity.virtual_id_length,
            "group_id_length": c.identity.group_id_length,
            "protected_qq": c.identity.protected_qq,
            "reserved_ids": c.identity.reserved_ids,
            "whitelist": c.identity.whitelist,
            "commands": {
                "bind": c.identity.commands.bind,
                "verify": c.identity.commands.verify,
                "unbind": c.identity.commands.unbind,
                "rebind": c.identity.commands.rebind,
                "status": c.identity.commands.status,
                "help": c.identity.commands.help,
                "link": c.identity.commands.link,
            },
            "prompt": {
                "enabled": c.identity.prompt.enabled,
                "cooldown_seconds": c.identity.prompt.cooldown_seconds,
                "message": c.identity.prompt.message,
            },
            "messages": c.identity.messages,
        },
        "verification": {
            "code_length": c.verification.code_length,
            "expire_seconds": c.verification.expire_seconds,
            "resend_interval_seconds": c.verification.resend_interval_seconds,
            "max_attempts": c.verification.max_attempts,
            "max_per_user_per_hour": c.verification.max_per_user_per_hour,
            "max_per_email_per_hour": c.verification.max_per_email_per_hour,
            "global_per_hour": c.verification.global_per_hour,
        },
        "smtp": {
            "enabled": c.smtp.enabled,
            "host": c.smtp.host,
            "port": c.smtp.port,
            "username_configured": !c.smtp.username.is_empty(),
            "from_configured": !c.smtp.from.is_empty(),
            "password_configured": !c.smtp.password.is_empty() || !c.smtp.password_env.is_empty(),
            "password_env_present": resolve_optional_secret(&c.smtp.password, &c.smtp.password_env).is_some(),
        },
        "message": {
            "format": c.message.format,
            "mention": c.message.mention,
            "unsupported": c.message.unsupported,
            "context_ttl_seconds": c.message.context_ttl_seconds,
            "max_replies": c.message.max_replies,
            "message_cache_ttl_seconds": c.message.message_cache_ttl_seconds,
            "record_content": c.message.record_content,
        },
        "media": {
            "max_download_bytes": c.media.max_download_bytes,
            "download_timeout_seconds": c.media.download_timeout_seconds,
            "compress_enabled": c.media.compress_enabled,
            "compress_threshold_bytes": c.media.compress_threshold_bytes,
            "compress_level": c.media.compress_level,
        },
        "webui": {
            "enabled": c.webui.enabled,
            "listen": c.webui.listen,
            "password_env_present": resolve_optional_secret(&c.webui.password, &c.webui.password_env).is_some(),
        },
        "bots": bots,
        "defaults": {
            "server": {"log_level": "info", "json": false},
            "database": {"busy_timeout_ms": 5000},
            "identity": {
                "mode": "optional",
                "verification": "qq_email",
                "allow_group_binding": true,
                "virtual_id_length": 12,
                "group_id_length": 12,
                "protected_qq": [],
                "reserved_ids": [],
                "whitelist": [],
            },
            "identity.commands": {
                "bind": "/bind",
                "verify": "/bindcode",
                "unbind": "/unbind",
                "rebind": "/rebind",
                "status": "/mybind",
                "help": "/bindhelp",
                "link": "/link",
            },
            "identity.prompt": {
                "enabled": true,
                "cooldown_seconds": 60,
                "message": "使用本 Bot 前需要绑定 QQ 账号。请私聊 Bot 发送 /bind <QQ号> 完成绑定。",
            },
            "identity.messages": IdentityMessages::default(),
            "message": {
                "format": "array",
                "mention": "strip",
                "unsupported": "reject",
                "context_ttl_seconds": 300,
                "max_replies": 5,
                "message_cache_ttl_seconds": 86400,
                "record_content": false,
            },
            "media": {
                "max_download_bytes": 5000000,
                "download_timeout_seconds": 30,
                "compress_enabled": false,
                "compress_threshold_bytes": 2000000,
                "compress_level": 2,
            },
            "verification": {
                "code_length": 6,
                "expire_seconds": 300,
                "resend_interval_seconds": 60,
                "max_attempts": 5,
                "max_per_user_per_hour": 5,
                "max_per_email_per_hour": 5,
                "global_per_hour": 100,
            },
            "smtp": {
                "enabled": false,
                "host": "smtp.qq.com",
                "port": 465,
            },
        },
    })
}

fn invalid(message: &str) -> Value {
    json!({"error": message})
}

fn set_table_item(table: &mut Table, k: &str, mut item: Item) {
    if let Some(prev) = table.get(k).and_then(Item::as_value)
        && let Some(next) = item.as_value_mut()
    {
        *next.decor_mut() = prev.decor().clone();
    }
    table.insert(k, item);
}

/// 将整批字段修改应用到 `toml_edit` 文档，返回本次变更是否包含需重启项。
///
/// SECURITY: 对只写式敏感字段留空时跳过（保持原值）；修改后端 URL 时强制保持原 scheme 与 host 不变。
fn apply(doc: &mut DocumentMut, groups: &Value, patch: &Value) -> Result<bool> {
    let updates = patch.as_object().ok_or(Fault::Invalid)?;
    ensure!(!updates.is_empty(), Fault::Invalid);
    let mut restart = false;
    for (path, changes) in updates {
        let table = if path == "identity.messages" {
            ensure_table(doc, path)?
        } else {
            section(doc, path).ok_or(Fault::Invalid)?
        };
        let entries = changes.as_object().ok_or(Fault::Invalid)?;
        ensure!(!entries.is_empty(), Fault::Invalid);
        for (k, v) in entries {
            // 只写式敏感字段：留空表示保持原值，绝不通过 groups 回显。
            if (path == "smtp" && matches!(k.as_str(), "username" | "from" | "password"))
                || (path == "webui" && k == "password")
                || (path == "server" && k == "log_dir")
            {
                let Some(s) = v.as_str() else {
                    bail!(Fault::Invalid)
                };
                ensure!(valid_text(s, 512), Fault::Invalid);
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if path == "smtp" && k == "from" {
                    trimmed.parse::<lettre::message::Mailbox>()?;
                }
                if path == "webui" && k == "password" {
                    ensure!(trimmed.len() >= 12, Fault::Invalid);
                    table.remove("password_env");
                    set_table_item(table, k, value(trimmed));
                    continue;
                }
                if path == "smtp" && k == "password" {
                    table.remove("password_env");
                    set_table_item(table, k, value(trimmed));
                    continue;
                }
                set_table_item(table, k, value(trimmed));
                restart |= path == "server" && k == "log_dir";
                continue;
            }
            if path == "server" && k == "clear_log_dir" && v.as_bool() == Some(true) {
                table.remove("log_dir");
                restart = true;
                continue;
            }

            let old = &groups[path]["values"][k];
            let item = match (old, v) {
                (Value::Bool(_), Value::Bool(x)) => value(*x),
                (Value::Number(_), Value::Number(x)) => value(x.as_i64().ok_or(Fault::Invalid)?),
                (Value::Array(_), Value::Array(_)) => {
                    if matches!(k.as_str(), "events") {
                        str_array_item(&parse_str_vec(v)?)
                    } else if matches!(
                        k.as_str(),
                        "protected_qq"
                            | "reserved_ids"
                            | "whitelist"
                            | "groups"
                            | "deny_groups"
                            | "users"
                    ) {
                        i64_array_item(&parse_i64_vec(v)?)
                    } else {
                        bail!(Fault::Invalid)
                    }
                }
                (Value::String(_), Value::String(x))
                    if if path == "identity.messages" {
                        let single_line = k == "email_subject";
                        valid_message_text(x, if single_line { 200 } else { 2048 }, !single_line)
                    } else if path == "identity.prompt" && k == "message" {
                        valid_message_text(x, 2048, true)
                    } else {
                        valid_text(x, 2048)
                    } =>
                {
                    if k == "mode" {
                        ensure!(
                            matches!(x.as_str(), "disabled" | "optional" | "required" | "inherit"),
                            Fault::Invalid
                        )
                    }
                    if k == "verification" && path == "identity" {
                        ensure!(
                            matches!(x.as_str(), "none" | "qq_email" | "admin"),
                            Fault::Invalid
                        )
                    }
                    if k == "transport" {
                        ensure!(matches!(x.as_str(), "ws" | "webhook"), Fault::Invalid)
                    }
                    if k == "format" && path == "message" {
                        ensure!(matches!(x.as_str(), "array" | "string"), Fault::Invalid)
                    }
                    if k == "mention" && path == "message" {
                        ensure!(
                            matches!(x.as_str(), "strip" | "keep" | "at"),
                            Fault::Invalid
                        )
                    }
                    if k == "unsupported" && path == "message" {
                        ensure!(
                            matches!(x.as_str(), "reject" | "ignore" | "fallback_text"),
                            Fault::Invalid
                        )
                    }
                    if k == "log_level" {
                        tracing_subscriber::EnvFilter::try_new(x)?;
                    }
                    if k == "url" {
                        let u = reqwest::Url::parse(x)?;
                        // 防止改地址时把原有后端凭据转发到另一个主机。
                        let prev = reqwest::Url::parse(old.as_str().ok_or(Fault::Invalid)?)?;
                        ensure!(
                            prev.host() == u.host() && prev.scheme() == u.scheme(),
                            Fault::Denied
                        );
                        ensure!(
                            u.username().is_empty()
                                && u.password().is_none()
                                && u.query().is_none()
                                && u.fragment().is_none(),
                            Fault::Invalid
                        )
                    }
                    value(x.as_str())
                }
                _ => bail!(Fault::Invalid),
            };
            // 仅数据库路径/超时、日志输出目标/格式、WebUI 监听地址真正需要重启
            restart |= (path == "database")
                || (path == "server" && k == "json")
                || (path == "webui" && matches!(k.as_str(), "enabled" | "listen"));
            if k == "mode" && path.starts_with("bots.") && v == "inherit" {
                table.remove(k);
                continue;
            }
            set_table_item(table, k, item);
        }
    }
    Ok(restart)
}

fn validate_bot_id(id: &str) -> Result<()> {
    let id = id.trim();
    ensure!(
        !id.is_empty()
            && id.len() <= 64
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
        Fault::Invalid
    );
    Ok(())
}

fn apply_bot_create(doc: &mut DocumentMut, config: &Config, req: &Value) -> Result<String> {
    let data = req["bot"].as_object().ok_or(Fault::Invalid)?;
    let id = data
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or(Fault::Invalid)?;
    validate_bot_id(id)?;
    ensure!(
        !config.bots.iter().any(|b| b.id == id),
        "Bot ID 已存在 / Bot ID already exists"
    );
    let enabled = data
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let app_id = data
        .get("app_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or(Fault::Invalid)?;
    ensure!(!app_id.is_empty() && valid_text(app_id, 64), Fault::Invalid);
    let self_id = data.get("self_id").and_then(Value::as_i64).unwrap_or(0);
    ensure!(self_id >= 0, Fault::Invalid);
    let transport = data
        .get("transport")
        .and_then(Value::as_str)
        .unwrap_or("webhook");
    ensure!(matches!(transport, "ws" | "webhook"), Fault::Invalid);
    let mode = data
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("inherit");
    ensure!(
        matches!(mode, "inherit" | "disabled" | "optional" | "required"),
        Fault::Invalid
    );
    let direct_secret = data
        .get("app_secret")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let secret_env = data
        .get("app_secret_env")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut tbl = Table::new();
    tbl.insert("id", value(id));
    tbl.insert("enabled", value(enabled));
    tbl.insert("app_id", value(app_id));
    if let Some(sec) = direct_secret {
        ensure!(valid_text(sec, 512), Fault::Invalid);
        tbl.insert("app_secret", value(sec));
    } else if let Some(env_name) = secret_env {
        ensure!(env_var_valid(env_name), Fault::Invalid);
        tbl.insert("app_secret_env", value(env_name));
    } else {
        tbl.insert("app_secret", value(""));
    }
    tbl.insert("self_id", value(self_id));
    tbl.insert("transport", value(transport));
    if mode != "inherit" {
        tbl.insert("mode", value(mode));
    }
    if transport == "webhook" {
        let listen = data
            .get("webhook_listen")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("127.0.0.1:7901");
        let path = data
            .get("webhook_path")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("/qq/webhook");
        ensure!(
            listen.parse::<std::net::SocketAddr>().is_ok(),
            Fault::Invalid
        );
        ensure!(path_ok(path), Fault::Invalid);
        let mut wh = Table::new();
        wh.insert("listen", value(listen));
        wh.insert("path", value(path));
        tbl.insert("webhook", Item::Table(wh));
    }
    tbl.insert("backends", value(Array::new()));

    if !doc.contains_key("bots") {
        doc.insert("bots", Item::ArrayOfTables(ArrayOfTables::new()));
    }
    let bots = doc
        .get_mut("bots")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or(Fault::Invalid)?;
    bots.push(tbl);
    Ok(id.to_string())
}

fn apply_bot_update(doc: &mut DocumentMut, config: &Config, req: &Value) -> Result<String> {
    let idx = req["bot_index"].as_u64().ok_or(Fault::Invalid)? as usize;
    let expect_id = req["bot_id"].as_str().ok_or(Fault::Invalid)?;
    let existing = config.bots.get(idx).ok_or(Fault::Missing)?;
    ensure!(existing.id == expect_id, Fault::Conflict);
    let patch = req["bot"].as_object().ok_or(Fault::Invalid)?;
    let table = section(doc, &format!("bots.{idx}")).ok_or(Fault::Missing)?;

    if let Some(id_val) = patch.get("id").and_then(Value::as_str) {
        let next_id = id_val.trim();
        validate_bot_id(next_id)?;
        ensure!(
            config
                .bots
                .iter()
                .enumerate()
                .all(|(i, b)| i == idx || b.id != next_id),
            "Bot ID 已存在 / Bot ID already exists"
        );
        set_table_item(table, "id", value(next_id));
    }
    if let Some(enabled) = patch.get("enabled").and_then(Value::as_bool) {
        set_table_item(table, "enabled", value(enabled));
    }
    if let Some(app_id) = patch.get("app_id").and_then(Value::as_str) {
        let s = app_id.trim();
        ensure!(!s.is_empty() && valid_text(s, 64), Fault::Invalid);
        set_table_item(table, "app_id", value(s));
    }
    if let Some(self_id) = patch.get("self_id").and_then(Value::as_i64) {
        ensure!(self_id >= 0, Fault::Invalid);
        set_table_item(table, "self_id", value(self_id));
    }
    if let Some(mode) = patch.get("mode").and_then(Value::as_str) {
        ensure!(
            matches!(mode, "inherit" | "disabled" | "optional" | "required"),
            Fault::Invalid
        );
        if mode == "inherit" {
            table.remove("mode");
        } else {
            set_table_item(table, "mode", value(mode));
        }
    }
    if let Some(secret) = patch.get("app_secret").and_then(Value::as_str) {
        let s = secret.trim();
        if !s.is_empty() {
            ensure!(valid_text(s, 512), Fault::Invalid);
            table.remove("app_secret_env");
            set_table_item(table, "app_secret", value(s));
        }
    } else if let Some(secret_env) = patch.get("app_secret_env").and_then(Value::as_str) {
        let s = secret_env.trim();
        if !s.is_empty() {
            ensure!(env_var_valid(s), Fault::Invalid);
            table.remove("app_secret");
            set_table_item(table, "app_secret_env", value(s));
        }
    }
    if let Some(transport) = patch.get("transport").and_then(Value::as_str) {
        ensure!(matches!(transport, "ws" | "webhook"), Fault::Invalid);
        set_table_item(table, "transport", value(transport));
        if transport == "webhook" && !table.contains_key("webhook") {
            let mut wh = Table::new();
            wh.insert("listen", value("127.0.0.1:7901"));
            wh.insert("path", value(format!("/qq/webhook/{}", existing.id)));
            table.insert("webhook", Item::Table(wh));
        }
    }
    if patch.contains_key("webhook_listen") || patch.contains_key("webhook_path") {
        let listen = patch
            .get("webhook_listen")
            .and_then(Value::as_str)
            .map(str::trim);
        let path = patch
            .get("webhook_path")
            .and_then(Value::as_str)
            .map(str::trim);
        if !table.contains_key("webhook") {
            let mut wh = Table::new();
            wh.insert("listen", value("127.0.0.1:7901"));
            wh.insert("path", value(format!("/qq/webhook/{}", existing.id)));
            table.insert("webhook", Item::Table(wh));
        }
        let wh = table
            .get_mut("webhook")
            .and_then(Item::as_table_mut)
            .ok_or(Fault::Invalid)?;
        if let Some(l) = listen {
            ensure!(l.parse::<std::net::SocketAddr>().is_ok(), Fault::Invalid);
            set_table_item(wh, "listen", value(l));
        }
        if let Some(p) = path {
            ensure!(path_ok(p), Fault::Invalid);
            set_table_item(wh, "path", value(p));
        }
    }
    if let Some(groups_obj) = patch.get("groups").and_then(Value::as_object) {
        let mut tbl = Table::new();
        for (ext, gid) in groups_obj {
            ensure!(valid_text(ext, 128) && !ext.is_empty(), Fault::Invalid);
            let n = gid.as_i64().ok_or(Fault::Invalid)?;
            ensure!(n > 0, Fault::Invalid);
            tbl.insert(ext, value(n));
        }
        table.insert("groups", Item::Table(tbl));
    }
    if let Some(modes_obj) = patch.get("group_modes").and_then(Value::as_object) {
        let mut tbl = Table::new();
        for (gid, mode_val) in modes_obj {
            ensure!(number(gid).is_ok(), Fault::Invalid);
            let m = mode_val.as_str().ok_or(Fault::Invalid)?;
            if m == "inherit" {
                continue;
            }
            ensure!(
                matches!(m, "disabled" | "optional" | "required"),
                Fault::Invalid
            );
            tbl.insert(gid, value(m));
        }
        if tbl.is_empty() {
            table.remove("group_modes");
        } else {
            table.insert("group_modes", Item::Table(tbl));
        }
    }
    Ok(expect_id.to_string())
}

fn apply_bot_delete(doc: &mut DocumentMut, config: &Config, req: &Value) -> Result<String> {
    let idx = req["bot_index"].as_u64().ok_or(Fault::Invalid)? as usize;
    let expect_id = req["bot_id"].as_str().ok_or(Fault::Invalid)?;
    let existing = config.bots.get(idx).ok_or(Fault::Missing)?;
    ensure!(existing.id == expect_id, Fault::Conflict);
    let bots = doc
        .get_mut("bots")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or(Fault::Missing)?;
    bots.remove(idx);
    Ok(expect_id.to_string())
}

fn fill_backend_fields(
    table: &mut Table,
    btype: &str,
    patch: &serde_json::Map<String, Value>,
    existing: Option<&Backend>,
) -> Result<()> {
    if let Some(enabled) = patch.get("enabled").and_then(Value::as_bool) {
        set_table_item(table, "enabled", value(enabled));
    }
    if matches!(btype, "ws_reverse" | "http_post") {
        if let Some(raw_url) = patch.get("url").and_then(Value::as_str) {
            let trimmed = raw_url.trim();
            if !trimmed.is_empty() {
                let u = reqwest::Url::parse(trimmed)?;
                ensure!(
                    if btype == "http_post" {
                        matches!(u.scheme(), "http" | "https")
                    } else {
                        matches!(u.scheme(), "ws" | "wss")
                    },
                    Fault::Invalid
                );
                ensure!(
                    u.username().is_empty()
                        && u.password().is_none()
                        && u.query().is_none()
                        && u.fragment().is_none(),
                    Fault::Invalid
                );
                // 防止修改连接地址把现有凭据转发到别的主机。
                if let Some(old) = existing {
                    let has_creds = !old.access_token.is_empty()
                        || !old.secret.is_empty()
                        || !old.access_token_env.is_empty()
                        || !old.secret_env.is_empty()
                        || !old.headers.is_empty()
                        || !is_safe_url(&old.url);
                    if has_creds && !old.url.is_empty() {
                        let prev = reqwest::Url::parse(&old.url)?;
                        ensure!(
                            prev.host() == u.host() && prev.scheme() == u.scheme(),
                            Fault::Denied
                        );
                    }
                }
                set_table_item(table, "url", value(trimmed));
            }
        }
    } else {
        if let Some(listen) = patch.get("listen").and_then(Value::as_str) {
            let s = listen.trim();
            ensure!(s.parse::<std::net::SocketAddr>().is_ok(), Fault::Invalid);
            set_table_item(table, "listen", value(s));
        }
        if let Some(path) = patch.get("path").and_then(Value::as_str) {
            let s = path.trim();
            ensure!(s.is_empty() || path_ok(s), Fault::Invalid);
            set_table_item(table, "path", value(s));
        }
    }
    for (key, min, max) in [
        ("heartbeat_interval_ms", 500i64, 3_600_000i64),
        ("reconnect_interval_ms", 100i64, 60_000i64),
        ("retries", 0i64, 8i64),
    ] {
        if let Some(n) = patch.get(key).and_then(Value::as_i64) {
            ensure!((min..=max).contains(&n), Fault::Invalid);
            set_table_item(table, key, value(n));
        }
    }
    for key in [
        "allow_actions",
        "allow_send",
        "allow_manage",
        "verified_only",
    ] {
        if let Some(b) = patch.get(key).and_then(Value::as_bool) {
            set_table_item(table, key, value(b));
        }
    }
    if let Some(ev) = patch.get("events") {
        set_table_item(table, "events", str_array_item(&parse_str_vec(ev)?));
    }
    for key in ["groups", "deny_groups", "users"] {
        if let Some(arr) = patch.get(key) {
            set_table_item(table, key, i64_array_item(&parse_i64_vec(arr)?));
        }
    }
    for (direct_key, env_key) in [
        ("access_token", "access_token_env"),
        ("secret", "secret_env"),
    ] {
        if let Some(direct) = patch.get(direct_key).and_then(Value::as_str) {
            let s = direct.trim();
            if !s.is_empty() {
                ensure!(valid_text(s, 512), Fault::Invalid);
                table.remove(env_key);
                set_table_item(table, direct_key, value(s));
                continue;
            }
        }
        if let Some(env_name) = patch.get(env_key).and_then(Value::as_str) {
            let s = env_name.trim();
            if !s.is_empty() {
                ensure!(env_var_valid(s), Fault::Invalid);
                table.remove(direct_key);
                set_table_item(table, env_key, value(s));
            }
        }
    }
    Ok(())
}

fn apply_backend_create(doc: &mut DocumentMut, config: &Config, req: &Value) -> Result<String> {
    let bot_idx = req["bot_index"].as_u64().ok_or(Fault::Invalid)? as usize;
    let bot = config.bots.get(bot_idx).ok_or(Fault::Missing)?;
    let data = req["backend"].as_object().ok_or(Fault::Invalid)?;
    let id = data
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or(Fault::Invalid)?;
    validate_bot_id(id)?;
    ensure!(
        !bot.backends.iter().any(|a| a.id == id),
        "后端 ID 已存在 / Backend ID already exists"
    );
    let btype = data
        .get("type")
        .and_then(Value::as_str)
        .ok_or(Fault::Invalid)?;
    ensure!(
        matches!(btype, "ws_reverse" | "ws" | "http" | "http_post"),
        Fault::Invalid
    );
    let mut tbl = Table::new();
    tbl.insert("id", value(id));
    tbl.insert("enabled", value(false));
    tbl.insert("type", value(btype));
    fill_backend_fields(&mut tbl, btype, data, None)?;

    let bot_tbl = section(doc, &format!("bots.{bot_idx}")).ok_or(Fault::Missing)?;
    let is_array_of_tables = bot_tbl
        .get("backends")
        .is_some_and(Item::is_array_of_tables);
    if !is_array_of_tables {
        bot_tbl.insert("backends", Item::ArrayOfTables(ArrayOfTables::new()));
    }
    let backends = bot_tbl
        .get_mut("backends")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or(Fault::Invalid)?;
    backends.push(tbl);
    Ok(format!("{}/{id}", bot.id))
}

fn apply_backend_update(doc: &mut DocumentMut, config: &Config, req: &Value) -> Result<String> {
    let bot_idx = req["bot_index"].as_u64().ok_or(Fault::Invalid)? as usize;
    let be_idx = req["backend_index"].as_u64().ok_or(Fault::Invalid)? as usize;
    let expect_id = req["backend_id"].as_str().ok_or(Fault::Invalid)?;
    let bot = config.bots.get(bot_idx).ok_or(Fault::Missing)?;
    let existing = bot.backends.get(be_idx).ok_or(Fault::Missing)?;
    ensure!(existing.id == expect_id, Fault::Conflict);
    let data = req["backend"].as_object().ok_or(Fault::Invalid)?;
    let table = section(doc, &format!("bots.{bot_idx}.backends.{be_idx}")).ok_or(Fault::Missing)?;

    if let Some(id_val) = data.get("id").and_then(Value::as_str) {
        let next_id = id_val.trim();
        validate_bot_id(next_id)?;
        ensure!(
            bot.backends
                .iter()
                .enumerate()
                .all(|(i, a)| i == be_idx || a.id != next_id),
            "后端 ID 已存在 / Backend ID already exists"
        );
        set_table_item(table, "id", value(next_id));
    }
    // 禁止通过原地修改更换类型，避免残留错配字段。
    fill_backend_fields(table, &existing.r#type, data, Some(existing))?;
    Ok(format!("{}/{}", bot.id, existing.id))
}

fn apply_backend_delete(doc: &mut DocumentMut, config: &Config, req: &Value) -> Result<String> {
    let bot_idx = req["bot_index"].as_u64().ok_or(Fault::Invalid)? as usize;
    let be_idx = req["backend_index"].as_u64().ok_or(Fault::Invalid)? as usize;
    let expect_id = req["backend_id"].as_str().ok_or(Fault::Invalid)?;
    let bot = config.bots.get(bot_idx).ok_or(Fault::Missing)?;
    let existing = bot.backends.get(be_idx).ok_or(Fault::Missing)?;
    ensure!(existing.id == expect_id, Fault::Conflict);
    let bot_tbl = section(doc, &format!("bots.{bot_idx}")).ok_or(Fault::Missing)?;
    let backends = bot_tbl
        .get_mut("backends")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or(Fault::Missing)?;
    backends.remove(be_idx);
    if backends.is_empty() {
        bot_tbl.insert("backends", value(Array::new()));
    }
    Ok(format!("{}/{expect_id}", bot.id))
}

fn apply_group_mode(doc: &mut DocumentMut, config: &Config, req: &Value) -> Result<String> {
    let app = req["app"].as_str().ok_or(Fault::Invalid)?;
    let gid = req["group_id"].as_i64().ok_or(Fault::Invalid)?;
    ensure!(gid > 0, Fault::Invalid);
    let mode = req["mode"].as_str().ok_or(Fault::Invalid)?;
    ensure!(
        matches!(mode, "inherit" | "disabled" | "optional" | "required"),
        Fault::Invalid
    );
    let idx = config
        .bots
        .iter()
        .position(|b| b.app_id == app)
        .ok_or(Fault::Missing)?;
    let table = section(doc, &format!("bots.{idx}")).ok_or(Fault::Missing)?;
    let gid_key = gid.to_string();
    if mode == "inherit" {
        if let Some(gm) = table.get_mut("group_modes").and_then(Item::as_table_mut) {
            gm.remove(&gid_key);
            if gm.is_empty() {
                table.remove("group_modes");
            }
        }
    } else {
        if !table.contains_key("group_modes") {
            table.insert("group_modes", Item::Table(Table::new()));
        }
        let gm = table
            .get_mut("group_modes")
            .and_then(Item::as_table_mut)
            .ok_or(Fault::Invalid)?;
        set_table_item(gm, &gid_key, value(mode));
    }
    Ok(format!("{app}:{gid}={mode}"))
}

/// 将单条配置校验错误转换为适合 WebUI 展示的中英双语提示。
fn friendly_validation_error(err: &anyhow::Error) -> String {
    let msg = err.to_string();
    match msg.as_str() {
        "identity.*_id_length" => "虚拟用户 ID 与群 ID 长度必须介于 8–12 位 / ID lengths must be 8–12 digits".into(),
        "verification" => "验证码或限流参数超出合法范围 / Verification limits out of range".into(),
        "message" => "消息协议或 TTL 参数无效（缓存时间须 ≥ 上下文有效期）/ Invalid message or TTL settings".into(),
        "media" => "媒体下载与压缩阈值范围为 1 B–20 MB，超时 1–120 秒，压缩等级 0–6 / Invalid media limits".into(),
        "database.path/busy_timeout_ms" => "数据库路径不能为空，锁等待超时为 1–120000 ms / Invalid database settings".into(),
        "identity.commands" => "用户命令不得为空、含空格或彼此重复 / Commands must be non-empty, spaceless, and unique".into(),
        "identity.prompt" => "绑定提示文案不能为空且冷却时间须 ≥ 0 / Invalid prompt settings".into(),
        "identity.messages" => "提示文案不能为空，且单条不超过 2048 字节 / Message templates must be non-empty and within length limits".into(),
        "identity.messages.email_subject" => "邮件主题不能为空、不能换行且不超过 200 字节 / Email subject must be single-line and <= 200 bytes".into(),
        "identity.messages.email_body_code" => "邮件正文模板必须包含 {code} 占位符 / email_body must contain {code}".into(),
        "identity.messages.link_token" => "群聊关联口令模板必须包含 {token} 占位符 / link_token must contain {token}".into(),
        "SMTP 未配置" | "required 需要配置 SMTP" => "强制绑定模式配合邮箱验证需要先启用并配置 SMTP / Enable SMTP before using required mode with qq_email".into(),
        _ if msg.starts_with("缺少环境变量 ")
            || msg.starts_with("required ")
            || msg.starts_with("identity.")
            || msg.starts_with("重复监听 ")
            || msg.starts_with("bots.")
            || msg.starts_with("backends.")
            || msg.starts_with("webhook.")
            || msg.starts_with("smtp.")
            || msg.contains("id/app_id/self_id")
            || msg.contains("access_token_env") => msg,
        _ => "请检查实例、地址、凭据及端口 / Check bot, address, credentials and ports".into(),
    }
}

/// 以排他创建与 `0600` 权限写入新文件并执行 `sync_all` 落盘。
async fn write_new(path: &Path, text: &str) -> Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(path).await?;
    file.write_all(text.as_bytes()).await?;
    file.sync_all().await?;
    Ok(())
}

impl Editor {
    /// 创建绑定指定配置文件路径的编辑器实例。
    pub fn new(path: String) -> Self {
        Self {
            path: path.into(),
            writing: false.into(),
            restart_pending: false.into(),
        }
    }

    /// 返回自进程启动以来是否已有需要重启才能生效的配置写入。
    pub fn is_restart_pending(&self) -> bool {
        self.restart_pending.load(Relaxed)
    }

    /// 从磁盘重新读取并解析最新配置（不经过内存快照）。
    pub async fn read_config(&self) -> Result<Config> {
        let path = fs::canonicalize(&self.path).await?;
        let raw = fs::read_to_string(&path).await?;
        Ok(toml::from_str(&raw)?)
    }

    /// 测试辅助：不经完整 `Runtime`，仅向静态 Bot 列表同步更新提示与配置快照。
    #[cfg(test)]
    pub async fn request(&self, s: &Store, bots: &[Arc<Bridge>], req: &Value) -> Result<Value> {
        self.request_inner(s, bots, None, req).await
    }

    /// 处理管理台配置读写请求，保存成功后立即调用 `runtime.apply` 执行热重载。
    pub async fn request_live(&self, runtime: &runtime::Runtime, req: &Value) -> Result<Value> {
        let bots = runtime.bots();
        self.request_inner(&runtime.s, &bots, Some(runtime), req)
            .await
    }

    async fn request_inner(
        &self,
        s: &Store,
        bots: &[Arc<Bridge>],
        runtime: Option<&runtime::Runtime>,
        req: &Value,
    ) -> Result<Value> {
        let op = string(&req["op"])?;
        let save = op != "config_read";
        let _guard = if save {
            ensure!(req["confirm"] == true, Fault::Denied);
            ensure!(!self.writing.swap(true, Relaxed), Fault::Conflict);
            Some(Guard(&self.writing))
        } else {
            None
        };
        let path = fs::canonicalize(&self.path).await?;
        let raw = fs::read_to_string(&path).await?;
        let mut doc = raw.parse::<DocumentMut>()?;
        let config: Config = toml::from_str(&raw)?;
        let groups = fields(&config, &mut doc);
        let rev = s.digest(&raw);
        if !save {
            return Ok(json!({
                "revision": rev,
                "groups": groups,
                "meta": meta_snapshot(&config),
                "restart_pending": self.restart_pending.load(Relaxed),
            }));
        }
        if req["revision"] != rev {
            return Ok(invalid(
                "配置文件已被修改，请重新载入 / File changed; reload first",
            ));
        }
        let mut audit_label = "web:config_saved";
        let restart = match op {
            "config_save" => match apply(&mut doc, &groups, &req["changes"]) {
                Ok(r) => r,
                Err(e) => {
                    return Ok(invalid(if matches!(fault(&e), Fault::Denied) {
                        "安全限制：禁止将现有后端凭据重定向至其他主机或协议 / Denied: host or scheme change blocked"
                    } else {
                        "字段或取值无效 / Invalid field or value"
                    }));
                }
            },
            "bot_create" => {
                audit_label = "web:bot_create";
                if let Err(e) = apply_bot_create(&mut doc, &config, req) {
                    return Ok(invalid(&e.to_string()));
                }
                false
            }
            "bot_update" => {
                audit_label = "web:bot_update";
                if let Err(e) = apply_bot_update(&mut doc, &config, req) {
                    return Ok(invalid(&e.to_string()));
                }
                false
            }
            "bot_delete" => {
                audit_label = "web:bot_delete";
                if let Err(e) = apply_bot_delete(&mut doc, &config, req) {
                    return Ok(invalid(&e.to_string()));
                }
                false
            }
            "backend_create" => {
                audit_label = "web:backend_create";
                if let Err(e) = apply_backend_create(&mut doc, &config, req) {
                    return Ok(invalid(&e.to_string()));
                }
                false
            }
            "backend_update" => {
                audit_label = "web:backend_update";
                if let Err(e) = apply_backend_update(&mut doc, &config, req) {
                    let msg = e.to_string();
                    return Ok(invalid(if matches!(fault(&e), Fault::Denied) {
                        "安全限制：修改主机或协议请直接编辑配置文件并重新核对凭据 / Denied: changing host/scheme with credentials requires editing config file"
                    } else {
                        &msg
                    }));
                }
                false
            }
            "backend_delete" => {
                audit_label = "web:backend_delete";
                if let Err(e) = apply_backend_delete(&mut doc, &config, req) {
                    return Ok(invalid(&e.to_string()));
                }
                false
            }
            "group_mode_set" => {
                audit_label = "web:group_mode_set";
                if let Err(e) = apply_group_mode(&mut doc, &config, req) {
                    return Ok(invalid(&e.to_string()));
                }
                false
            }
            _ => bail!(Fault::Invalid),
        };
        let text = doc.to_string();
        let Ok(next) = toml::from_str::<Config>(&text) else {
            return Ok(invalid("配置格式错误 / Invalid configuration"));
        };
        if let Err(err) = next.validate() {
            return Ok(invalid(&friendly_validation_error(&err)));
        }
        let tmp = path.with_extension(format!("{}.tmp", random()));
        let backup = path.with_extension(format!("{}.backup", &random()[..12]));
        let result: Result<()> = async {
            write_new(&tmp, &text).await?;
            write_new(&backup, &raw).await?;
            ensure!(fs::read_to_string(&path).await? == raw, Fault::Conflict);
            storage::audit(&mut *s.db.acquire().await?, "web:config_save_requested", 0).await?;
            fs::rename(&tmp, &path).await?;
            Ok(())
        }
        .await;
        if let Err(e) = result {
            let _ = fs::remove_file(&tmp).await;
            return Err(e);
        }
        if restart {
            self.restart_pending.store(true, Relaxed);
        }
        let mut reload_errors = Vec::new();
        let mut password_updated = false;
        if let Some(rt) = runtime {
            let report = rt.apply(&next, true).await;
            reload_errors = report.errors;
            password_updated = report.password_updated;
        } else {
            s.set_cfg(next.clone());
            for b in bots {
                b.prompt.send_replace(next.identity.prompt.clone());
            }
        }
        if let Ok(mut db) = s.db.acquire().await {
            let _ = storage::audit(&mut db, audit_label, 0).await;
        }
        Ok(json!({
            "revision": s.digest(&text),
            "groups": fields(&next, &mut doc),
            "meta": meta_snapshot(&next),
            "restart": restart,
            "restart_pending": self.restart_pending.load(Relaxed),
            "reload_errors": reload_errors,
            "password_updated": password_updated,
        }))
    }
}
