//! Kasane（重ね）独立 QQ 官方 Bot OneBot v11 协议中转服务入口。
//!
//! 负责声明全部内部模块、定义统一错误分类 `Fault` 及基础解析/随机/时间辅助函数，
//! 启动流程由 `cli::run` 接管。
use anyhow::{Context, Result, anyhow, bail, ensure};
use bridge::{Bridge, Route};
use config::*;
use serde_json::{Value, json};
use sqlx::{Row, SqliteConnection, SqlitePool, query as q, query_scalar as scalar};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicI64, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};
use storage::Store;
use tokio_util::{sync::CancellationToken, task::TaskTracker};
mod action;
mod binding;
mod bridge;
mod cli;
mod config;
mod cq;
mod logbuf;
mod media;
mod qq;
mod runtime;
mod settings;
mod storage;
#[cfg(test)]
mod tests;
mod transport;
mod web;

/// 协议与业务处理的统一错误分类。
///
/// 通过 `code` 映射到 OneBot v11 动作响应 `retcode`，`Display` 文本作为默认错误描述。
#[derive(Debug, thiserror::Error, Clone, Copy)]
enum Fault {
    /// 参数格式非法、媒体类型不受支持或校验失败（`1400`）。
    #[error("参数或数据格式错误")]
    Invalid,
    /// 目标身份、群映射或消息记录不存在（`1404`）。
    #[error("未找到对应场景的身份或消息")]
    Missing,
    /// 真实 QQ 绑定冲突、状态不匹配或合并前提不满足（`1409`）。
    #[error("身份冲突或绑定状态不匹配")]
    Conflict,
    /// 权限不足、凭据无效、受保护号码或安全策略拒绝（`1403`）。
    #[error("权限不足")]
    Denied,
    /// QQ 官方能力或当前实现暂不支持的动作或消息段（`1501`）。
    #[error("官方能力或当前实现不支持此操作")]
    Unsupported,
    /// 被动回复窗口已过期、次数耗尽、验证码或关联码失效（`1410`）。
    #[error("上下文已失效或可用次数已耗尽")]
    Expired,
    /// 触发本地或上游限流、并发槽位耗尽（`1429`）。
    #[error("请求过于频繁")]
    Rate,
    /// 上游连接异常、超时或结果未知（`1504`）。
    #[error("上游连接失败，请勿盲目重发")]
    Network,
    /// QQ 官方 API 返回非成功状态码或业务错误码（`1502`）。
    #[error("QQ API 请求失败，错误码 {0}")]
    Upstream(i64),
    /// 未开启正文持久化导致 `get_msg` 无法读取消息内容（`1406`）。
    #[error("未记录消息正文")]
    NoContent,
    /// 未归类的内部错误（`1500`）。
    #[error("内部处理失败")]
    Internal,
}
impl Fault {
    /// 返回对应的 OneBot 动作响应 `retcode`。
    fn code(self) -> i64 {
        match self {
            Self::Invalid => 1400,
            Self::Missing => 1404,
            Self::Conflict => 1409,
            Self::Denied => 1403,
            Self::Unsupported => 1501,
            Self::Expired => 1410,
            Self::Rate => 1429,
            Self::Network => 1504,
            Self::Upstream(_) => 1502,
            Self::NoContent => 1406,
            Self::Internal => 1500,
        }
    }
}
/// 从 `anyhow::Error` 提取内嵌的 `Fault`；未匹配时归为 `Fault::Internal`。
fn fault(e: &anyhow::Error) -> Fault {
    e.downcast_ref().copied().unwrap_or(Fault::Internal)
}

/// 返回当前 Unix 秒级时间戳。
fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// 生成 32 字节密码学随机数的十六进制字符串（64 位小写 hex）。
fn random() -> String {
    hex::encode(rand::random::<[u8; 32]>())
}

/// 提取非空 JSON 字符串切片；空串或非字符串返回 `Fault::Invalid`。
fn string(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| Fault::Invalid.into())
}

/// 解析无前导零的纯 ASCII 数字字符串为 `i64`。
fn number(s: &str) -> Result<i64> {
    ensure!(
        !s.starts_with('0') && s.bytes().all(|x| x.is_ascii_digit()),
        Fault::Invalid
    );
    Ok(s.parse().map_err(|_| Fault::Invalid)?)
}

/// 从 JSON 正整数或数字字符串解析正 `i64`。
fn int(v: &Value) -> Result<i64> {
    if let Some(n) = v.as_i64() {
        ensure!(n > 0, Fault::Invalid);
        Ok(n)
    } else {
        number(string(v)?)
    }
}
#[tokio::main]
async fn main() -> Result<()> {
    cli::run().await
}
