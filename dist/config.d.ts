export declare const DEFAULT_MCP_OUTPUT_BYTES: number;
export declare const DEFAULT_UPLOAD_MODEL = "gpt-5.4";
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
export declare function expandHome(inputPath: string): string;
export declare function parseCliArgs(argv: readonly string[]): CliOptions;
export declare function isLoopbackHost(host: string): boolean;
export declare function normalizeCprsBackendBase(rawUrl: string, allowHttpGateway?: boolean): string;
export declare function loadConfig(cli?: CliOptions, env?: NodeJS.ProcessEnv): Config;
