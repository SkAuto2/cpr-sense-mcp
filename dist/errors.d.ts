export declare class SafeError extends Error {
}
export declare class RecoverableError extends SafeError {
}
export declare class ResponseLimitError extends RecoverableError {
}
export declare const CPRS_ERROR_CODES: readonly ["video_file_unavailable", "invalid_video_request", "request_too_large", "account_policy_filtered", "video_expired", "video_not_ready", "video_media_limit_exceeded"];
export type CprsErrorCode = (typeof CPRS_ERROR_CODES)[number];
export declare const STORAGE_ERROR_CODES: readonly ["MissingRequiredHeader", "InvalidHeaderValue", "MissingRequiredQueryParameter", "InvalidQueryParameterValue", "InvalidBlobType", "InvalidRequest", "AuthenticationFailed", "SignatureDoesNotMatch", "BadDigest"];
export type StorageErrorCode = (typeof STORAGE_ERROR_CODES)[number];
export declare const STORAGE_ERROR_HEADERS: readonly ["x-ms-blob-type", "x-ms-client-request-id", "Content-Length", "Content-Type", "x-ms-version"];
export type StorageErrorHeader = (typeof STORAGE_ERROR_HEADERS)[number];
export declare class RemoteError extends SafeError {
    readonly status: number;
    readonly stage: 'gateway' | 'storage-upload';
    readonly code?: (CprsErrorCode | StorageErrorCode) | undefined;
    readonly missingHeader?: StorageErrorHeader | undefined;
    constructor(status: number, stage: 'gateway' | 'storage-upload', code?: (CprsErrorCode | StorageErrorCode) | undefined, missingHeader?: StorageErrorHeader | undefined);
    get retryable(): boolean;
}
export declare function isRecoverable(error: unknown): boolean;
export declare function fail(message: string): never;
export declare function safeMessage(error: unknown): string;
export declare function checkAbort(signal: AbortSignal): void;
