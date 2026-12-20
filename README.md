# cpr-sense-mcp

面向 **Codex Proxy RS (CPRS)** 与 Codex / Claude Code 的轻量原生**音视频理解**本地 MCP 服务（Node.js ≥ 22.16，无需本地 FFmpeg、Python 或 `uv`）。

融合了 [`muxsense-mcp`](https://github.com/Gululu8023/muxsense-mcp) 的本地免网关音频直读、流式安全护栏与 [`codex-proxy-rs`](https://github.com/zyycn/codex-proxy-rs) 原生视频直传协议：

- **`audio_read`**：纯本地免网关读取 `.wav` / `.mp3` / `.flac` / `.ogg` / `.aac` / `.m4a` / `.webm` 并以内联 MCP 音频送入当前对话。
- **`video_get_metadata`**：经 CPRS `/v1/openai/backend-api/files` 申请签名直传原视频至上游存储，确认后调 `video_understanding.get_metadata` 返回时长、尺寸、音轨与 `video_id` / `source_ref`；同一进程内未改动文件自动命中缓存免重传。
- **`video_view`**：按时间窗分段抽帧与抽音（单段上限 60 秒 / 60 帧，支持 `frames`、`audio` 或同时获取，内置响应体积保护与过期引用自动清缓存提示）。
- **单 Key 零环境变量**：支持直接传 `--config ~/.codex/config.toml` 自动读取 CPRS 地址、单 Key 与默认模型（配合 [`SkAuto2/cpr-video-router`](https://github.com/SkAuto2/cpr-video-router) 插件即可单 Key 自动精准路由到支持视频的 OAuth 账号）。

## 1. 快速自检（不上传文件，不消耗额度）

```bash
npx -y --allow-git=all github:SkAuto2/cpr-sense-mcp \
  --config "$HOME/.codex/config.toml" \
  --root "$HOME/Videos/cpr" \
  --check
```

若已配置 `NPM_TOKEN` 发布至 npm，可直接写 `npx -y cpr-sense-mcp@latest`。输出 `OK: audio_read, video_get_metadata, video_view` 即表示网关工具发现成功。

## 2. 注册到 Codex `~/.codex/config.toml`

### 方式 A：复用 `config.toml` 单 Key（推荐）

```toml
[mcp_servers.cpr_sense]
command = "npx"
args = [
  "-y", "--allow-git=all", "github:SkAuto2/cpr-sense-mcp",
  "--config", "/Users/you/.codex/config.toml",
  "--root", "/Users/you/Videos/cpr",
]
startup_timeout_sec = 120
tool_timeout_sec = 600
```

- `--root` 限定允许读取的专用隔离目录（支持相对路径，并在不支持表单弹窗的客户端中以该目录作为安全沙盒边界）。若省略 `--root`，则要求传入绝对路径并通过客户端表单逐次确认。
- 需要单独固定上传声明模型时，可在 `args` 末尾追加 `"--model", "gpt-5.4"`。

### 方式 B：环境变量模式

```toml
[mcp_servers.cpr_sense]
command = "npx"
args = ["-y", "--allow-git=all", "github:SkAuto2/cpr-sense-mcp", "--root", "/Users/you/Videos/cpr"]
env_vars = ["CPR_BASE_URL", "CPR_API_KEY", "CPR_MODEL"]
startup_timeout_sec = 120
tool_timeout_sec = 600
```

### 方式 C：仅启用纯本地音频理解（免网关）

```toml
[mcp_servers.cpr_sense]
command = "npx"
args = ["-y", "--allow-git=all", "github:SkAuto2/cpr-sense-mcp"]
```

## License

Apache-2.0（详见 `LICENSE` 与 `NOTICE`）。
