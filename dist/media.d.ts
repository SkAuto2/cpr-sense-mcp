import { type BigIntStats } from 'node:fs';
import { type FileHandle } from 'node:fs/promises';
export interface FileIdentity {
    requestedPath: string;
    resolvedRequestedPath: string;
    path: string;
    filename: string;
    mime: string;
    size: number;
    identity: BigIntStats;
    withinRoot: boolean;
}
export declare function sameFileStats(a: BigIntStats, b: BigIntStats): boolean;
export declare function validateLocalPath(path: string, platform?: NodeJS.Platform): void;
export declare function isWithinRoot(rootDir: string, targetPath: string): boolean;
export declare function inspectFile(inputPath: string, kind: 'audio' | 'video', maximum: number, mime?: string, rootDir?: string): Promise<FileIdentity>;
export declare function openAuthorized(file: FileIdentity, signal: AbortSignal, rootDir?: string): Promise<FileHandle>;
export declare function verifyUnchanged(file: FileIdentity, handle: FileHandle, signal: AbortSignal): Promise<void>;
export declare function validateMagic(file: FileIdentity, handle: FileHandle, signal: AbortSignal): Promise<void>;
export declare function originalBytes(file: FileIdentity, handle: FileHandle, signal: AbortSignal): AsyncGenerator<Buffer>;
