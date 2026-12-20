import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from './config.js';
import { type FileIdentity } from './media.js';
import { uploadHeaders } from './network.js';
export type MediaContent = Extract<CallToolResult['content'][number], {
    type: 'text' | 'image' | 'audio';
}>;
export declare const VIDEO_METADATA_TOOL = "video_understanding.get_metadata";
export declare const VIDEO_VIEW_TOOL = "video_understanding.video_view";
interface CachedUpload {
    stats: BigIntStats;
    fileId: string;
    sourceRef: string;
    metadataContent: MediaContent[];
    cachedAtMs: number;
}
export interface VideoViewInput {
    sourceRef: string;
    fileId: string;
    start: number;
    end?: number;
    resolution?: number | {
        width: number;
        height: number;
    };
    fps: number;
    modalities: ('frames' | 'audio')[];
    cursor?: string;
}
export declare function normalizeFileId(raw: string): string;
export declare function sampleCount(start: number, end: number, fps: number): number;
export declare class CprsVideoClient {
    private readonly config;
    private readonly allowHttpStorageLoopback;
    private readonly cache;
    constructor(config: Config, allowHttpStorageLoopback?: boolean);
    get enabled(): boolean;
    lookupCached(file: FileIdentity): CachedUpload | undefined;
    evictByFileId(fileId: string): void;
    private endpointUrl;
    private postJson;
    private rpc;
    checkTools(signal: AbortSignal): Promise<string[]>;
    createTicket(file: FileIdentity, signal: AbortSignal): Promise<{
        fileId: string;
        uploadUrl: URL;
        uploadHeaders: ReturnType<typeof uploadHeaders>;
    }>;
    streamUpload(file: FileIdentity, handle: FileHandle, ticket: Awaited<ReturnType<CprsVideoClient['createTicket']>>, signal: AbortSignal): Promise<void>;
    confirmAndFetchMetadata(file: FileIdentity, fileId: string, signal: AbortSignal): Promise<MediaContent[]>;
    viewSegment(input: VideoViewInput, signal: AbortSignal): Promise<MediaContent[]>;
}
export {};
