export class SafeError extends Error {
}
export class RecoverableError extends SafeError {
}
export class ResponseLimitError extends RecoverableError {
}
export const CPRS_ERROR_CODES = [
    'video_file_unavailable',
    'invalid_video_request',
    'request_too_large',
    'account_policy_filtered',
    'video_expired',
    'video_not_ready',
    'video_media_limit_exceeded',
];
export const STORAGE_ERROR_CODES = [
    'MissingRequiredHeader',
    'InvalidHeaderValue',
    'MissingRequiredQueryParameter',
    'InvalidQueryParameterValue',
    'InvalidBlobType',
    'InvalidRequest',
    'AuthenticationFailed',
    'SignatureDoesNotMatch',
    'BadDigest',
];
export const STORAGE_ERROR_HEADERS = [
    'x-ms-blob-type',
    'x-ms-client-request-id',
    'Content-Length',
    'Content-Type',
    'x-ms-version',
];
export class RemoteError extends SafeError {
    status;
    stage;
    code;
    missingHeader;
    constructor(status, stage, code, missingHeader) {
        const label = stage === 'storage-upload' ? 'Storage upload' : 'CPRS gateway request';
        const redirect = [300, 301, 302, 303, 307, 308].includes(status);
        const header = stage === 'storage-upload' && code === 'MissingRequiredHeader' && missingHeader
            ? `, HeaderName: ${missingHeader}`
            : '';
        const expiredHint = stage === 'gateway' && (code === 'video_file_unavailable' || code === 'video_expired')
            ? ' Upstream video reference expired; call video_get_metadata again on the local file path to refresh.'
            : '';
        const policyHint = stage === 'gateway' && code === 'account_policy_filtered'
            ? ' No video-capable OAuth account matched in CPRS; check the cpr-video-router allowlist.'
            : '';
        super(`${label} failed (HTTP ${status}${code ? `, ${code}` : ''}${header}).${redirect ? ' Redirects are refused.' : ''}${expiredHint}${policyHint}`);
        this.status = status;
        this.stage = stage;
        this.code = code;
        this.missingHeader = missingHeader;
    }
    get retryable() {
        return this.status === 408 || this.status === 429 || this.status >= 500;
    }
}
export function isRecoverable(error) {
    return error instanceof RecoverableError || (error instanceof RemoteError && error.retryable);
}
export function fail(message) {
    throw new SafeError(message);
}
export function safeMessage(error) {
    return error instanceof SafeError
        ? error.message
        : 'Operation failed safely. Check CPRS configuration or retry.';
}
export function checkAbort(signal) {
    if (signal.aborted)
        fail('Operation cancelled or timed out.');
}
