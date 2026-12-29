//! OneBot CQ 码编解码模块。
//!
//! 仅对下游动作中的消息字符串做语法级解析与转义，用户输入内容始终作为数据段处理。
use super::*;

/// 构造纯文本消息段。
pub fn text(s: &str) -> Value {
    json!({"type":"text","data":{"text":s}})
}

/// 反转义 CQ 文本及参数值中的保留字符实体。
///
/// NOTE: `&amp;` 必须最后替换，避免将 `&#91;` 等字面实体双重解码。
pub fn decode(s: &str) -> String {
    s.replace("&#91;", "[")
        .replace("&#93;", "]")
        .replace("&#44;", ",")
        .replace("&amp;", "&")
}

/// 转义文本中的 `&`、`[` 和 `]`，防止被下游误解析为 CQ 控制码。
fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('[', "&#91;")
        .replace(']', "&#93;")
}

/// 将 OneBot 消息段数组编码为 CQ 字符串。
///
/// # Errors
///
/// 消息段缺少字符串 `type`、文本段缺少字符串 `text` 或非文本段 `data` 不是对象时返回 `Fault::Invalid`。
pub fn encode(parts: &[Value]) -> Result<String> {
    let mut s = String::new();
    for x in parts {
        let t = string(&x["type"])?;
        let d = &x["data"];
        if t == "text" {
            s += &escape(d["text"].as_str().ok_or(Fault::Invalid)?);
            continue;
        }
        s += &format!("[CQ:{t}");
        for (k, v) in d.as_object().ok_or(Fault::Invalid)? {
            let val = v
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| v.to_string());
            s += &format!(",{k}={}", escape(&val).replace(',', "&#44;"))
        }
        s.push(']')
    }
    Ok(s)
}

/// 将 OneBot `message` 字段解析为消息段数组。
///
/// `auto` 为 `true` 时将字符串原样视为纯文本，不解析 `[CQ:...]` 标记；
/// 输入已是数组时限制最大段数为 256 并原样克隆返回。
///
/// # Errors
///
/// 段数超过 256、非数组且非有效非空字符串，或 `[CQ:...]` 语法不完整时返回 `Fault::Invalid`。
pub fn parse(v: &Value, auto: bool) -> Result<Vec<Value>> {
    // 1. 已是消息段数组时仅做长度上限校验。
    if let Some(a) = v.as_array() {
        ensure!(a.len() <= 256, Fault::Invalid);
        return Ok(a.clone());
    }
    let mut s = string(v)?;
    if auto {
        return Ok(vec![text(s)]);
    }

    // 2. 逐段扫描并切分普通文本与 [CQ:type,k=v,...] 标签。
    let mut a = vec![];
    while let Some(i) = s.find("[CQ:") {
        ensure!(a.len() < 256, Fault::Invalid);
        if i > 0 {
            a.push(text(&decode(&s[..i])))
        }
        let (head, tail) = s[i + 4..].split_once(']').ok_or(Fault::Invalid)?;
        let mut it = head.split(',');
        let t = it.next().ok_or(Fault::Invalid)?;
        let mut d = json!({});
        for p in it {
            let (k, v) = p.split_once('=').ok_or(Fault::Invalid)?;
            d[k] = json!(decode(v))
        }
        a.push(json!({"type":t,"data":d}));
        s = tail
    }

    // 3. 保留尾部剩余普通文本。
    if !s.is_empty() {
        a.push(text(&decode(s)))
    }
    Ok(a)
}
#[test]
fn escape_roundtrip() {
    let a = vec![
        text("猫\n[CQ:at,qq=3]&amp;"),
        json!({"type":"image","data":{"file":"a,b]"}}),
    ];
    assert_eq!(parse(&json!(encode(&a).unwrap()), false).unwrap(), a)
}
#[test]
fn literal() {
    assert_eq!(
        parse(&json!("[CQ:at,qq=2]"), true).unwrap()[0]["type"],
        "text"
    )
}
