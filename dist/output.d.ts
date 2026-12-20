import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { type Config } from './config.js';
export declare function outputLimit(config: Config): number;
export declare function responseBytes(result: CallToolResult, requestId: string | number): number;
export declare function audioResponseBytes(size: number, mime: string, requestId: string | number): number;
export declare function boundResult(result: CallToolResult, requestId: string | number, limit: number, message: string): CallToolResult;
