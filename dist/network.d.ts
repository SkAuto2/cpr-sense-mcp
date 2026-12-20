import { type OutgoingHttpHeaders } from 'node:http';
import type { Config } from './config.js';
export declare function validateDestination(url: URL, storage?: boolean, allowHttpStorageLoopback?: boolean, allowHttpGateway?: boolean): void;
export declare function validateStorageAddresses(url: URL, addresses: readonly {
    address: string;
}[], allowFakeIp?: boolean, allowHttpStorageLoopback?: boolean): void;
export declare function raceAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T>;
export interface RequestSpec {
    method: 'POST' | 'PUT';
    headers: OutgoingHttpHeaders;
    body: Buffer | AsyncIterable<Buffer>;
    length: number;
    storage?: boolean;
}
export declare function requestBytes(url: URL, spec: RequestSpec, config: Config, parent: AbortSignal, allowHttpStorageLoopback?: boolean): Promise<Buffer>;
export declare function uploadHeaders(value: unknown, mime: string): OutgoingHttpHeaders;
