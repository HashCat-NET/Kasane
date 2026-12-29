# 构建和测试
使用稳定 Rust 2024。cargo fmt --all -- --check、cargo check --workspace --all-targets、cargo clippy --workspace --all-targets -- -D warnings、cargo test --workspace、cargo build --workspace --release。前端为内嵌原生 HTML/CSS/JS，无 Node 运行依赖。

cargo test --release benchmark -- --nocapture：本机 macOS ARM64 单次样本，100 次身份分配 21.90 ms、读取 1.72 ms、并发读取合计 2.52 ms；10000 次 CQ 解析 9.31 ms、编码 3.20 ms、事件序列化 3.71 ms、两路内存广播并取出 0.382 ms。不是网络吞吐量承诺。

测试需允许本机回环监听。QQ 和 SMTP 是本机 Mock，未验证真实平台、SMTP TLS、网关恢复及其他操作系统。
