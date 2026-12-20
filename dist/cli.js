#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, parseCliArgs } from './config.js';
import { CprsVideoClient } from './cprs.js';
import { safeMessage } from './errors.js';
import { createServer, SERVER_VERSION } from './server.js';
const HELP_TEXT = `cpr-sense-mcp v${SERVER_VERSION}
Native audio & video understanding MCP server for Codex Proxy RS (CPRS).

Usage:
  cpr-sense-mcp [options]

Options:
  --config <path>   Read CPRS base_url, static key, and model from Codex config.toml
  --root <dir>      Optional: restrict file access to a directory (enables relative paths)
  --model <name>    Optional: override upload model name declared to CPRS
  --confirm         Optional: require interactive form confirmation before reading/uploading
  --check           Verify CPRS video MCP tool discovery without uploading files
  -h, --help        Show this help message
  -v, --version     Print version
`;
const controller = new AbortController();
try {
    const cli = parseCliArgs(process.argv.slice(2));
    if (cli.help) {
        process.stdout.write(HELP_TEXT);
        process.exit(0);
    }
    if (cli.version) {
        process.stdout.write(`${SERVER_VERSION}\n`);
        process.exit(0);
    }
    const config = loadConfig(cli);
    if (cli.check) {
        const client = new CprsVideoClient(config);
        if (!client.enabled) {
            process.stderr.write('CPRS gateway is not configured. Pass --config ~/.codex/config.toml or set CPR_BASE_URL and CPR_API_KEY.\n');
            process.exit(1);
        }
        await client.checkTools(controller.signal);
        process.stdout.write('OK: audio_read, video_get_metadata, video_view\n');
        process.exit(0);
    }
    const server = createServer(config, { signal: controller.signal });
    let closing = false;
    const close = () => {
        if (closing)
            return;
        closing = true;
        controller.abort();
        void server.close().catch(() => {
            process.exitCode = 1;
        });
    };
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    process.stdin.once('end', close);
    server.server.onclose = () => controller.abort();
    const transport = new StdioServerTransport();
    await server.connect(transport);
}
catch (err) {
    process.stderr.write(`cpr-sense-mcp: ${safeMessage(err)}\n`);
    process.exitCode = 1;
}
