# cpr-sense-mcp

面向 **Codex Proxy RS (CPRS)** 与 Codex / Claude Code 的轻量原生**音视频理解**本地 MCP 服务（Node.js ≥ 22.16，无需本地 FFmpeg、Python 或 `uv`）。

默认原生支持直接读取任意本机音视频文件（绝对路径、不限目录、不弹窗）；如需沙盒目录限制或弹窗确认，可按需传入 `--root` / `--confirm`。

- **`audio_read`**：纯本地免网关读取 `.wav` / `.mp3` / `.flac` / `.ogg` / `.aac` / `.m4a` / `.webm` 并以内联 MCP 音频送入当前对话。
- **`video_get_metadata`**：经 CPRS `/v1/openai/backend-api/files` 申请签名直传原视频至上游存储，确认后调 `video_understanding.get_metadata` 返回时长、尺寸、音轨与 `video_id` / `source_ref`；同一进程内未改动文件自动命中缓存免重传。
- **`video_view`**：按时间窗分段抽帧与抽音（单段最长 10,800 秒，支持 `frames`、`audio`、同时获取或用 `[]` 仅取元数据，内置响应体积保护与过期引用自动清缓存提示）。
- **单 Key 零环境变量**：支持直接传 `--config ~/.codex/config.toml` 自动读取 CPRS 地址、单 Key 与默认模型（配合 [`SkAuto2/cpr-video-router`](https://github.com/SkAuto2/cpr-video-router) 插件即可单 Key 自动精准路由到支持视频的 OAuth 账号）。

## 1. 快速自检（不上传文件，不消耗额度）

```bash
npx -y cpr-sense-mcp@latest --config "$HOME/.codex/config.toml" --check
```

输出 `OK: audio_read, video_get_metadata, video_view` 即表示网关工具发现成功。

## 2. 注册到 Codex `~/.codex/config.toml`

### 方式 A：复用 `config.toml` 单 Key（推荐）

```toml
[mcp_servers.cpr_sense]
command = "npx"
args = ["-y", "cpr-sense-mcp@latest", "--config", "~/.codex/config.toml"]
startup_timeout_sec = 120
tool_timeout_sec = 600
```

- 默认原生可直接读取任意本机常规音频和视频文件（无目录限制、无确认弹窗）。
- 可选参数：
  - `--root /path/to/dir`：仅允许读取该目录内的音视频并启用相对路径；
  - `--confirm`：开启交互式弹窗逐次确认；
  - `--model gpt-5.4`：单独固定上传声明模型（默认继承 `config.toml` 顶层 `model`）。

### 方式 B：环境变量模式

```toml
[mcp_servers.cpr_sense]
command = "npx"
args = ["-y", "cpr-sense-mcp@latest"]
env_vars = ["CPR_BASE_URL", "CPR_API_KEY", "CPR_MODEL"]
startup_timeout_sec = 120
tool_timeout_sec = 600
```

### 方式 C：仅启用纯本地音频理解（免网关）

```toml
[mcp_servers.cpr_sense]
command = "npx"
args = ["-y", "cpr-sense-mcp@latest"]
```

## License

Apache-2.0（详见 `LICENSE` 与 `NOTICE`）。

## video_view 时间窗与分页

传入 `video_get_metadata` 返回的 `source_ref` 或 `video_id`。时间范围为左闭右开，`start` 默认 0，省略 `end` 由上游决定（最多 600 秒，受采样限制）。兼容 `start_seconds`、`end_seconds`。可通过 `MAX_CLIP_SECONDS` 将单次时间跨度调低（1–10800 秒）。
`fps` 默认 1，允许大于 0 至 60 的小数。60 是每秒采样上限。单次返回量仍受上游分页、采样数量和本地字节预算限制。
`resolution` 可传短边上限（默认 360）或精确宽高，各值为 16–2048 的整数。

```json
{"source_ref":"sediment://file_example","start":0,"end":3,"fps":2,"resolution":{"width":1280,"height":736},"modalities":["frames","audio"]}
```

首个文本块有非空 `next_cursor` 时，将它作为 `cursor` 再请求，其他参数保持不变。响应过大时缩短时间窗、降低分辨率或采样率，并从新窗口第一页开始。
