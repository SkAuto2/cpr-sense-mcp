import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fail } from './errors.js';
import { parseCodexConfigToml } from './toml.js';

export const DEFAULT_MCP_OUTPUT_BYTES = 7 * 1024 ** 2;
export const DEFAULT_UPLOAD_MODEL = 'gpt-5.4';

export interface CliOptions {
  configPath?: string;
  rootPath?: string;
  modelOverride?: string;
  confirm: boolean;
  check: boolean;
  help: boolean;
  version: boolean;
}

export interface Config {
  /** Normalized CPRS `/v1/openai/backend-api` base URL (no trailing slash). */
  backendApiBase?: string;
  apiKey?: string;
  model: string;
  /** Optional canonical sandbox directory when `--root` is supplied. */
  rootDir?: string;
  /** Require interactive form confirmation before reading/uploading (default: false). */
  confirm: boolean;
  allowStorageFakeIp: boolean;
  allowHttpGateway: boolean;
  maxAudioBytes: number;
  maxVideoBytes: number;
  maxResponseBytes: number;
  maxMcpOutputBytes: number;
  maxClipSeconds: number;
  requestTimeoutMs: number;
  processingTimeoutMs: number;
  pollIntervalMs: number;
  consentTimeoutMs: number;
}

export function expandHome(inputPath: string): string {
  if (inputPath === '~') return homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return resolve(homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    confirm: false,
    check: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--confirm') {
      opts.confirm = true;
    } else if (arg === '--no-confirm') {
      opts.confirm = false;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--version' || arg === '-v') {
      opts.version = true;
    } else if (arg === '--config' || arg === '--root' || arg === '--model') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) fail(`Missing value for ${arg}.`);
      i += 1;
      if (arg === '--config') opts.configPath = next;
      else if (arg === '--root') opts.rootPath = next;
      else opts.modelOverride = next;
    } else if (arg.startsWith('--config=')) {
      opts.configPath = arg.slice('--config='.length);
    } else if (arg.startsWith('--root=')) {
      opts.rootPath = arg.slice('--root='.length);
    } else if (arg.startsWith('--model=')) {
      opts.modelOverride = arg.slice('--model='.length);
    } else {
      fail(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

function integer(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (env[key] === undefined) return fallback;
  if (!/^\d+$/.test(env[key]!)) fail(`Invalid ${key}.`);
  const value = Number(env[key]);
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(`Invalid ${key}.`);
  return value;
}

function boolean(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  if (env[key] === undefined) return fallback;
  if (env[key] === 'true') return true;
  if (env[key] === 'false') return false;
  fail(`Invalid ${key}.`);
}

export function isLoopbackHost(host: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host.toLowerCase());
}

export function normalizeCprsBackendBase(rawUrl: string, allowHttpGateway = false): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    fail('Invalid CPRS base_url.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    fail('CPRS base_url must not contain credentials, query parameters, or fragments.');
  }
  const isHttps = parsed.protocol === 'https:';
  const isAllowedHttp =
    parsed.protocol === 'http:' && (isLoopbackHost(parsed.hostname) || allowHttpGateway);
  if (!isHttps && !isAllowedHttp) {
    fail('CPRS base_url must use HTTPS (or loopback HTTP; set ALLOW_HTTP_GATEWAY=true for LAN HTTP).');
  }
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/openai/backend-api')) {
    return `${parsed.origin}${pathname}`;
  }
  if (!pathname.endsWith('/v1')) {
    pathname = `${pathname}/v1`;
  }
  return `${parsed.origin}${pathname}/openai/backend-api`;
}

export function loadConfig(
  cli: CliOptions = parseCliArgs([]),
  env: NodeJS.ProcessEnv = process.env,
): Config {
  const allowHttpGateway = boolean(env, 'ALLOW_HTTP_GATEWAY', false);
  let rootDir: string | undefined;
  const rawRoot = cli.rootPath ?? env.CPR_VIDEO_ROOT;
  if (rawRoot) {
    let resolvedRoot: string;
    try {
      resolvedRoot = realpathSync(expandHome(rawRoot));
      if (!statSync(resolvedRoot).isDirectory()) fail('--root must point to an existing directory.');
    } catch (err) {
      if (err instanceof Error && 'name' in err && err.constructor.name === 'SafeError') throw err;
      fail('--root must point to an existing directory.');
    }
    rootDir = resolvedRoot;
  }

  let tomlCfg: { baseUrl?: string; bearerToken?: string; model?: string } = {};
  const configPath = cli.configPath ?? env.CPR_CONFIG_PATH;
  if (configPath) {
    let content: string;
    try {
      content = readFileSync(expandHome(configPath), 'utf8');
    } catch {
      fail('Could not read Codex config.toml specified by --config.');
    }
    tomlCfg = parseCodexConfigToml(content);
  }

  const rawBaseUrl = env.CPR_BASE_URL ?? env.GATEWAY_BASE_URL ?? tomlCfg.baseUrl;
  const rawApiKey = env.CPR_API_KEY ?? env.GATEWAY_API_KEY ?? tomlCfg.bearerToken;

  let backendApiBase: string | undefined;
  if (rawBaseUrl) {
    backendApiBase = normalizeCprsBackendBase(rawBaseUrl, allowHttpGateway);
  }

  let apiKey: string | undefined;
  if (rawApiKey) {
    const trimmedKey = rawApiKey.trim();
    if (!/^[\x21-\x7e]{1,8192}$/.test(trimmedKey)) fail('Invalid CPRS API key format.');
    apiKey = trimmedKey;
  }

  const model = (
    cli.modelOverride ??
    env.CPR_MODEL ??
    tomlCfg.model ??
    env.GATEWAY_MODEL ??
    DEFAULT_UPLOAD_MODEL
  ).trim();
  if (!/^[A-Za-z0-9._:/-]{1,200}$/.test(model)) fail('Invalid upload model identifier.');

  return {
    ...(backendApiBase ? { backendApiBase } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(rootDir ? { rootDir } : {}),
    model,
    confirm: cli.confirm || boolean(env, 'CPR_CONFIRM', false),
    allowStorageFakeIp: boolean(env, 'ALLOW_STORAGE_FAKE_IP', true),
    allowHttpGateway,
    maxAudioBytes: integer(env, 'MAX_AUDIO_BYTES', 20 * 1024 ** 2, 1, 100 * 1024 ** 2),
    maxVideoBytes: integer(env, 'MAX_VIDEO_BYTES', 512 * 1024 ** 2, 1, 8 * 1024 ** 3),
    maxResponseBytes: integer(env, 'MAX_RESPONSE_BYTES', 32 * 1024 ** 2, 1024, 32 * 1024 ** 2),
    maxMcpOutputBytes: integer(
      env,
      'MAX_MCP_OUTPUT_BYTES',
      DEFAULT_MCP_OUTPUT_BYTES,
      1024,
      32 * 1024 ** 2,
    ),
    maxClipSeconds: integer(env, 'MAX_CLIP_SECONDS', 10_800, 1, 10_800),
    requestTimeoutMs: integer(env, 'REQUEST_TIMEOUT_MS', 120_000, 100, 600_000),
    processingTimeoutMs: integer(env, 'PROCESSING_TIMEOUT_MS', 120_000, 0, 3_600_000),
    pollIntervalMs: integer(env, 'POLL_INTERVAL_MS', 1_000, 10, 60_000),
    consentTimeoutMs: integer(env, 'CONSENT_TIMEOUT_MS', 300_000, 100, 1_800_000),
  };
}
