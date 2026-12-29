//! 媒体下载、安全校验、PNG 无损压缩与 QQ 富媒体上传模块。
//!
//! SECURITY: 外部 URL 仅允许公网 IPv4 地址并固定解析结果（DNS Pinning），禁用代理与重定向以防范 SSRF。
//! 支持对超过阈值的 PNG 图片在阻塞线程池执行 `oxipng` 无损压缩后再提交至 QQ `/files` 接口。
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::net::IpAddr;

/// 判断 IP 地址是否为允许访问的公网 IPv4 地址（排除私网、回环、链路本地、保留与组播段）。
fn public(ip: IpAddr) -> bool {
    let IpAddr::V4(v) = ip else { return false };
    let [a, b, c, _] = v.octets();
    !v.is_private()
        && !v.is_loopback()
        && !v.is_link_local()
        && !v.is_documentation()
        && a != 0
        && a < 224
        && !(a == 100 && (64..=127).contains(&b))
        && !(a == 198 && (18..=19).contains(&b))
        && !(a == 192 && (b == 0 || b == 88 && c == 99))
}
/// 从 `base64://` 或 HTTP(S) URL 读取媒体字节流，并在失败时写入细粒度的 `reason` 标识。
///
/// `limit` 为允许读取的最大原始字节数；`base64://` 文本长度上限按 `limit * 4 / 3 + 4` 预检。
async fn fetch(url: &str, limit: usize, reason: &mut &'static str) -> Result<Vec<u8>> {
    if let Some(s) = url.strip_prefix("base64://") {
        if s.len() > limit * 4 / 3 + 4 {
            *reason = "base64_too_large";
            bail!(Fault::Invalid);
        }
        let bytes = STANDARD.decode(s).map_err(|_| {
            *reason = "bad_base64";
            Fault::Invalid
        })?;
        if bytes.len() > limit {
            *reason = "too_large";
            bail!(Fault::Invalid);
        }
        return Ok(bytes);
    }
    let u = reqwest::Url::parse(url).map_err(|_| {
        *reason = "bad_url";
        Fault::Invalid
    })?;
    if !matches!(u.scheme(), "https" | "http") || !u.username().is_empty() || u.password().is_some()
    {
        *reason = "url_denied";
        bail!(Fault::Denied);
    }
    let host = u.host_str().ok_or_else(|| {
        *reason = "bad_url";
        Fault::Invalid
    })?;
    let port = u.port_or_known_default().ok_or_else(|| {
        *reason = "bad_url";
        Fault::Invalid
    })?;
    let addrs: Vec<_> = tokio::net::lookup_host((host, port))
        .await
        .inspect_err(|_| {
            *reason = "dns_error";
        })?
        .filter(|s| s.is_ipv4())
        .collect();
    if addrs.is_empty() || !addrs.iter().all(|x| public(x.ip())) {
        *reason = "private_ip";
        bail!(Fault::Denied);
    }
    let mut r = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(host, &addrs)
        .build()?
        .get(u)
        .send()
        .await
        .map_err(|_| {
            *reason = "network_error";
            Fault::Network
        })?;
    if !r.status().is_success() {
        *reason = "bad_status";
        bail!(Fault::Invalid);
    }
    if r.content_length().unwrap_or(0) > limit as u64 {
        *reason = "too_large";
        bail!(Fault::Invalid);
    }
    let mut out = vec![];
    while let Some(chunk) = r.chunk().await.inspect_err(|_| {
        *reason = "network_error";
    })? {
        if out.len() + chunk.len() > limit {
            *reason = "too_large";
            bail!(Fault::Invalid);
        }
        out.extend_from_slice(&chunk)
    }
    Ok(out)
}
/// 规范化 QQ 官方返回的 Bot 头像地址，将协议相对路径（`//`）或 `http://` 升级为 `https://`。
fn normalize_avatar_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    let candidate = if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else {
        trimmed.to_string()
    };
    let mut u = reqwest::Url::parse(&candidate).map_err(|_| Fault::Invalid)?;
    ensure!(
        u.username().is_empty() && u.password().is_none(),
        Fault::Denied
    );
    match u.scheme() {
        "https" => Ok(u.to_string()),
        // QQ /users/@me 实际返回 http://thirdqq.qlogo.cn/...，自动升级到 HTTPS 下载
        "http" => {
            u.set_scheme("https").map_err(|_| Fault::Invalid)?;
            Ok(u.to_string())
        }
        _ => Err(Fault::Denied.into()),
    }
}

/// 下载并校验 Bot 头像图片（限制 10 秒超时与 2 MB 体积，仅接受 `png`/`jpeg`/`webp`/`gif`）。
pub(crate) async fn fetch_avatar(url: &str) -> Result<(String, Vec<u8>)> {
    let upgraded = normalize_avatar_url(url)?;
    let mut reason = "";
    let bytes = tokio::time::timeout(
        Duration::from_secs(10),
        fetch(&upgraded, 2_000_000, &mut reason),
    )
    .await
    .map_err(|_| Fault::Network)??;
    let mime = infer::get(&bytes).map(|t| t.mime_type()).unwrap_or("");
    ensure!(
        matches!(
            mime,
            "image/png" | "image/jpeg" | "image/webp" | "image/gif"
        ),
        Fault::Invalid
    );
    Ok((mime.to_string(), bytes))
}

/// 使用 `oxipng` 预设等级（0–6）在内存中执行无损 PNG 压缩。
fn compress_png(data: &[u8], level: u8) -> Result<Vec<u8>> {
    let opts = oxipng::Options::from_preset(level.min(6));
    oxipng::optimize_from_memory(data, &opts).map_err(|e| anyhow!("oxipng: {e}"))
}

impl Bridge {
    /// 获取媒体、校验真实 MIME、按需执行 `oxipng` 压缩并上传至 QQ `/files` 接口（带 `blake3` 去重缓存）。
    ///
    /// # Errors
    ///
    /// 失败时通过 `reason` 回传具体原因标签（如 `base64_too_large`、`bad_mime_webp`、`upload_too_large`、`qq_files_api`）。
    /// NOTE: 单次直接上传 `file_data` 仍受 `MAX_UPLOAD_BYTES`（5 MB）限制，因此先压缩再做上传上限检查。
    pub async fn upload(
        &self,
        path: &str,
        url: &str,
        kind: i64,
        reason: &mut &'static str,
    ) -> Result<String> {
        let cfg = self.s.cfg();
        let m = &cfg.media;

        // 1. 在配置超时内拉取或解码媒体数据。
        let mut bytes = tokio::time::timeout(
            Duration::from_secs(m.download_timeout_seconds),
            fetch(url, m.max_download_bytes, reason),
        )
        .await
        .map_err(|_| {
            *reason = "timeout";
            Fault::Network
        })??;

        // 2. 通过文件魔数校验真实 MIME 类型，防止扩展名或响应头伪造。
        let mime = infer::get(&bytes).map(|t| t.mime_type()).unwrap_or("");
        let mime_ok = match kind {
            1 => matches!(mime, "image/png" | "image/jpeg"),
            2 => mime == "video/mp4",
            3 => mime.starts_with("audio/") || bytes.starts_with(b"#!SILK"),
            4 => !mime.is_empty(),
            _ => false,
        };
        if !mime_ok {
            *reason = match (kind, mime) {
                (1, "image/webp") => "bad_mime_webp",
                (1, "image/gif") => "bad_mime_gif",
                (1, "image/bmp") => "bad_mime_bmp",
                (_, "") => "bad_mime_unknown",
                _ => "bad_mime",
            };
            bail!(Fault::Invalid);
        }

        // 3. 开启压缩且为超阈值的 PNG 时，放到阻塞线程池执行 oxipng；未变小或失败则回退原图。
        let mut compressed = false;
        if kind == 1
            && mime == "image/png"
            && m.compress_enabled
            && bytes.len() > m.compress_threshold_bytes
        {
            let before = bytes.len();
            let level = m.compress_level;
            let input = bytes;
            match tokio::task::spawn_blocking(move || {
                let res = compress_png(&input, level);
                (input, res)
            })
            .await
            {
                Ok((original, Ok(optimized))) => {
                    if optimized.len() < original.len() {
                        compressed = true;
                        tracing::info!(
                            bot = %self.bot.id,
                            before,
                            after = optimized.len(),
                            level,
                            "PNG 已通过 oxipng 压缩"
                        );
                        bytes = optimized;
                    } else {
                        tracing::debug!(
                            bot = %self.bot.id,
                            before,
                            after = optimized.len(),
                            level,
                            "oxipng 压缩后未变小，保留原图"
                        );
                        bytes = original;
                    }
                }
                Ok((original, Err(e))) => {
                    tracing::warn!(
                        bot = %self.bot.id,
                        before,
                        error = %e,
                        "oxipng 压缩失败，回退原图"
                    );
                    bytes = original;
                }
                Err(e) => {
                    *reason = "compress_task_failed";
                    return Err(e.into());
                }
            }
        }

        // 4. 检查最终上传字节是否超过 QQ 直接上传上限（5 MB）。
        if bytes.len() > MAX_UPLOAD_BYTES {
            *reason = if compressed {
                "too_large_after_compress"
            } else {
                "upload_too_large"
            };
            bail!(Fault::Invalid);
        }

        // 5. 按最终字节摘要复用尚未过期的 file_info 缓存（预留 10 秒安全余量）。
        let key = self.s.digest(&format!(
            "{}:{path}:{kind}:{}",
            self.bot.app_id,
            blake3::hash(&bytes)
        ));
        if let Some(info) = scalar("select info from media where k=? and expires>unixepoch()+10")
            .bind(&key)
            .fetch_optional(&self.s.db)
            .await?
        {
            return Ok(info);
        }
        let r = self
            .api
            .call(
                reqwest::Method::POST,
                &format!("{path}/files"),
                json!({"file_type":kind,"file_data":STANDARD.encode(bytes),"srv_send_msg":false}),
            )
            .await
            .inspect_err(|_| {
                *reason = "qq_files_api";
            })?;
        let info = string(&r["file_info"]).inspect_err(|_| {
            *reason = "missing_file_info";
        })?;
        let ttl = r["ttl"].as_i64().unwrap_or(0).clamp(0, 86400);
        if ttl > 10 {
            q("insert or replace into media values(?,?,unixepoch()+?)")
                .bind(key)
                .bind(info)
                .bind(ttl)
                .execute(&self.s.db)
                .await?;
            q("delete from media where k in (select k from media order by expires desc limit -1 offset 1024)").execute(&self.s.db).await?;
        }
        Ok(info.into())
    }
}
#[test]
fn addresses() {
    for s in [
        "127.0.0.1",
        "169.254.169.254",
        "10.0.0.1",
        "::1",
        "100.100.100.200",
    ] {
        assert!(!public(s.parse().unwrap()))
    }
    assert_eq!(
        normalize_avatar_url("http://thirdqq.qlogo.cn/g?b=oidb").unwrap(),
        "https://thirdqq.qlogo.cn/g?b=oidb"
    );
    assert_eq!(
        normalize_avatar_url("//thirdqq.qlogo.cn/g?b=oidb").unwrap(),
        "https://thirdqq.qlogo.cn/g?b=oidb"
    );
    assert!(normalize_avatar_url("file:///etc/passwd").is_err());
    assert!(normalize_avatar_url("https://user:pass@thirdqq.qlogo.cn/g").is_err());
}

#[tokio::test]
async fn media_fetch_reasons() {
    let mut r = "";
    assert!(fetch("base64://AAAA", 2, &mut r).await.is_err());
    assert_eq!(r, "too_large");

    r = "";
    assert!(fetch("base64://AAAAAAAA", 2, &mut r).await.is_err());
    assert_eq!(r, "base64_too_large");

    r = "";
    assert!(fetch("base64://!!!", 16, &mut r).await.is_err());
    assert_eq!(r, "bad_base64");

    r = "";
    assert!(fetch("not a url", 16, &mut r).await.is_err());
    assert_eq!(r, "bad_url");

    r = "";
    assert!(fetch("file:///etc/passwd", 16, &mut r).await.is_err());
    assert_eq!(r, "url_denied");
}

#[test]
fn oxipng_compresses_valid_png() {
    // Minimal uncompressed 32x32 RGBA PNG generated via raw chunks using flate2-free approach?
    // Build a valid stored-deflate PNG right here to test oxipng end-to-end with zero extra deps.
    fn crc32(data: &[u8]) -> u32 {
        let mut c: u32 = 0xffff_ffff;
        for &b in data {
            c ^= b as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 {
                    0xedb8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
        }
        !c
    }
    fn adler32(data: &[u8]) -> u32 {
        let (mut a, mut b): (u32, u32) = (1, 0);
        for &x in data {
            a = (a + x as u32) % 65521;
            b = (b + a) % 65521;
        }
        (b << 16) | a
    }
    fn chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(tag);
        out.extend_from_slice(data);
        let crc = crc32(&out[start..]);
        out.extend_from_slice(&crc.to_be_bytes());
    }
    let w = 64u32;
    let h = 64u32;
    let mut raw = Vec::with_capacity(((w * 4 + 1) * h) as usize);
    for _ in 0..h {
        raw.push(0); // filter type 0
        raw.resize(raw.len() + (w * 4) as usize, 0x42);
    }
    // zlib stored block (uncompressed)
    let mut z = vec![0x78, 0x01, 0x01];
    let len = raw.len() as u16;
    z.extend_from_slice(&len.to_le_bytes());
    z.extend_from_slice(&(!len).to_le_bytes());
    z.extend_from_slice(&raw);
    z.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut png = vec![137, 80, 78, 71, 13, 10, 26, 10];
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(&mut png, b"IHDR", &ihdr);
    chunk(&mut png, b"IDAT", &z);
    chunk(&mut png, b"IEND", &[]);

    let out = compress_png(&png, 2).unwrap();
    assert!(out.len() < png.len(), "{} < {}", out.len(), png.len());
    assert_eq!(infer::get(&out).unwrap().mime_type(), "image/png");
}
