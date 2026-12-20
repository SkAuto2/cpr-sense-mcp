import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type Config } from './config.js';
import { CprsVideoClient } from './cprs.js';
export declare const SERVER_VERSION = "1.1.0";
export interface ServerOptions {
    signal?: AbortSignal;
    /** Test fixture injection only; CLI always enforces HTTPS signed storage. */
    allowHttpStorageLoopback?: boolean;
}
export declare function createServer(config?: Config, options?: ServerOptions): McpServer;
export declare function registerTools(server: Pick<McpServer, 'server' | 'registerTool'>, config: Config, client: CprsVideoClient, options?: ServerOptions): void;
