export class SafeError extends Error {}

export class RecoverableError extends SafeError {}

export class ResponseLimitError extends RecoverableError {}

export const CPRS_ERROR_CODES = [
  'video_file_unavailable',
  'invalid_video_request',
  'request_too_large',
  'account_policy_filtered',
  'video_expired',
  'video_not_ready',
  'video_media_limit_exceeded',
] as const;
export type CprsErrorCode = (typeof CPRS_ERROR_CODES)[number];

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
] as const;
export type StorageErrorCode = (typeof STORAGE_ERROR_CODES)[number];

export const STORAGE_ERROR_HEADERS = [
  'x-ms-blob-type',
  'x-ms-client-request-id',
  'Content-Length',
  'Content-Type',
  'x-ms-version',
] as const;
export type StorageErrorHeader = (typeof STORAGE_ERROR_HEADERS)[number];

export class RemoteError extends SafeError {
  constructor(
    readonly status: number,
    readonly stage: 'gateway' | 'storage-upload',
    readonly code?: CprsErrorCode | StorageErrorCode,
    readonly missingHeader?: StorageErrorHeader,
  ) {
    const label = stage === 'storage-upload' ? 'Storage upload' : 'CPRS gateway request';
    const redirect = [300, 301, 302, 303, 307, 308].includes(status);
    const header =
      stage === 'storage-upload' && code === 'MissingRequiredHeader' && missingHeader
        ? `, HeaderName: ${missingHeader}`
        : '';
    const expiredHint =
      stage === 'gateway' && (code === 'video_file_unavailable' || code === 'video_expired')
        ? ' Upstream video reference expired; call video_get_metadata again on the local file path to refresh.'
        : '';
    const policyHint =
      stage === 'gateway' && code === 'account_policy_filtered'
        ? ' No video-capable OAuth account matched in CPRS; check the cpr-video-router allowlist.'
        : '';
    super(
      `${label} failed (HTTP ${status}${code ? `, ${code}` : ''}${header}).${redirect ? ' Redirects are refused.' : ''}${expiredHint}${policyHint}`,
    );
  }

  get retryable(): boolean {
    return this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export function isRecoverable(error: unknown): boolean {
  return error instanceof RecoverableError || (error instanceof RemoteError && error.retryable);
}

export function fail(message: string): never {
  throw new SafeError(message);
}

export function safeMessage(error: unknown): string {
  return error instanceof SafeError
    ? error.message
    : 'Operation failed safely. Check CPRS configuration or retry.';
}

export function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) fail('Operation cancelled or timed out.');
}
