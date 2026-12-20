import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { once } from 'node:events';
import { isLoopbackHost } from './config.js';
import { checkAbort, fail, ResponseLimitError, RecoverableError, RemoteError, CPRS_ERROR_CODES, STORAGE_ERROR_CODES, STORAGE_ERROR_HEADERS, } from './errors.js';
function remoteFailure(error) {
    if (error &&
        typeof error === 'object' &&
        'code' in error &&
        typeof error.code === 'string' &&
        [
            'ABORT_ERR',
            'ECONNRESET',
            'ECONNREFUSED',
            'ECONNABORTED',
            'EPIPE',
            'ETIMEDOUT',
            'ENOTFOUND',
            'EAI_AGAIN',
            'ERR_STREAM_PREMATURE_CLOSE',
        ].includes(error.code)) {
        throw new RecoverableError('Remote connection failed, was cancelled, or timed out.');
    }
    throw error;
}
function knownCode(bytes) {
    try {
        const value = JSON.parse(bytes.toString('utf8'));
        if (!value ||
            typeof value !== 'object' ||
            !('error' in value) ||
            !value.error ||
            typeof value.error !== 'object' ||
            !('code' in value.error)) {
            return undefined;
        }
        const codeValue = value.error.code;
        return CPRS_ERROR_CODES.find(code => code === codeValue);
    }
    catch {
        return undefined;
    }
}
function storageErrorCode(value) {
    return STORAGE_ERROR_CODES.find(code => code === value);
}
function knownStorageCode(bytes) {
    const text = bytes.toString('utf8');
    try {
        const value = JSON.parse(text);
        if (!value ||
            typeof value !== 'object' ||
            !('error' in value) ||
            !value.error ||
            typeof value.error !== 'object' ||
            !('code' in value.error)) {
            return undefined;
        }
        return storageErrorCode(value.error.code);
    }
    catch {
        return storageErrorCode(/^\s*(?:<\?xml[^?]*\?>\s*)?<Error>\s*<Code>([A-Za-z]{1,64})<\/Code>/.exec(text)?.[1]);
    }
}
function knownMissingHeader(bytes) {
    const text = bytes.toString('utf8');
    if (!/^\s*(?:<\?xml[^?]*\?>\s*)?<Error>/.test(text))
        return undefined;
    const name = /<HeaderName>([A-Za-z-]{1,64})<\/HeaderName>/.exec(text)?.[1]?.toLowerCase();
    return STORAGE_ERROR_HEADERS.find(header => header.toLowerCase() === name);
}
function publicAddress(address) {
    if (isIP(address) === 4) {
        const [a = 0, b = 0, c = 0] = address.split('.').map(Number);
        return !(a === 0 ||
            a === 10 ||
            a === 127 ||
            a >= 224 ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 192 && b === 0) ||
            (a === 192 && b === 88 && c === 99) ||
            (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
            (a === 203 && b === 0 && c === 113));
    }
    if (isIP(address) !== 6)
        return false;
    const lower = new URL(`https://[${address}]/`).hostname.slice(1, -1);
    return (isIP(lower) === 6 &&
        /^[23]/.test(lower) &&
        !/^2001:(?:0*:|db8:|0?2:|1[0-9a-f]:|2[0-9a-f]:)/.test(lower) &&
        !lower.startsWith('2002:'));
}
export function validateDestination(url, storage = false, allowHttpStorageLoopback = false, allowHttpGateway = false) {
    const loopback = (!storage || allowHttpStorageLoopback) && isLoopbackHost(url.hostname);
    const supportedProtocol = url.protocol === 'https:' ||
        (url.protocol === 'http:' && (loopback || (!storage && allowHttpGateway)));
    if (url.username || url.password || url.hash || !supportedProtocol) {
        fail('Unsafe network destination refused.');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (storage && isIP(host) && !publicAddress(host) && !loopback) {
        fail('Unsafe storage destination refused.');
    }
    if (storage && host.toLowerCase() === 'localhost' && !loopback) {
        fail('Unsafe storage destination refused.');
    }
}
export function validateStorageAddresses(url, addresses, allowFakeIp = true, allowHttpStorageLoopback = false) {
    validateDestination(url, true, allowHttpStorageLoopback);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const normalized = host.toLowerCase().replace(/\.$/, '');
    const localName = normalized === 'localhost' || normalized.endsWith('.localhost');
    const loopback = allowHttpStorageLoopback && isLoopbackHost(url.hostname);
    const fakeDomain = allowFakeIp && url.protocol === 'https:' && !isIP(host) && !localName;
    const fakeAddress = (address) => isIP(address) === 4 && /^198\.(?:18|19)\./.test(address);
    if (!addresses.length ||
        (localName && !loopback) ||
        addresses.some(({ address }) => !publicAddress(address) &&
            !(fakeDomain && fakeAddress(address)) &&
            !(loopback && isLoopbackHost(address)))) {
        fail('Unsafe storage destination refused.');
    }
}
export async function raceAbort(operation, signal) {
    let listener;
    try {
        const cancelled = new Promise((_, reject) => {
            listener = () => reject(new RecoverableError('Operation cancelled or timed out.'));
            if (signal.aborted)
                listener();
            else
                signal.addEventListener('abort', listener, { once: true });
        });
        return await Promise.race([cancelled, operation]);
    }
    finally {
        if (listener)
            signal.removeEventListener('abort', listener);
    }
}
export async function requestBytes(url, spec, config, parent, allowHttpStorageLoopback = false) {
    validateDestination(url, spec.storage, allowHttpStorageLoopback, config.allowHttpGateway);
    const stage = spec.storage ? 'storage-upload' : 'gateway';
    const local = new AbortController();
    const signal = AbortSignal.any([
        parent,
        local.signal,
        AbortSignal.timeout(config.requestTimeoutMs),
    ]);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = await raceAbort(lookup(host, { all: true, verbatim: true }), signal).catch(remoteFailure);
    if (!addresses.length)
        fail('Unsafe network destination refused.');
    if (spec.storage) {
        validateStorageAddresses(url, addresses, config.allowStorageFakeIp, allowHttpStorageLoopback);
    }
    const pinned = addresses[0];
    checkAbort(signal);
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        method: spec.method,
        headers: { ...spec.headers, 'content-length': spec.length },
        agent: false,
        signal,
        maxHeaderSize: 16 * 1024,
        ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
        lookup: (_host, options, callback) => {
            if (options.all)
                callback(null, [pinned]);
            else
                callback(null, pinned.address, pinned.family);
        },
    });
    try {
        const response = new Promise((resolve, reject) => {
            request.on('error', reject);
            request.on('response', incoming => {
                const status = incoming.statusCode ?? 0;
                const failed = status < 200 || status >= 300;
                const headerCode = failed && spec.storage
                    ? storageErrorCode(incoming.headers['x-ms-error-code'])
                    : undefined;
                const limit = failed
                    ? Math.min(config.maxResponseBytes, 64 * 1024)
                    : config.maxResponseBytes;
                const chunks = [];
                let size = 0;
                incoming.on('error', reject);
                incoming.on('data', (chunk) => {
                    size += chunk.length;
                    if (size > limit) {
                        incoming.destroy();
                        reject(failed
                            ? new RemoteError(status, stage, headerCode)
                            : new ResponseLimitError('Remote response exceeds the configured limit.'));
                    }
                    else {
                        chunks.push(chunk);
                    }
                });
                incoming.on('end', () => {
                    const bytes = Buffer.concat(chunks);
                    if (failed) {
                        const code = spec.storage
                            ? headerCode ?? knownStorageCode(bytes)
                            : knownCode(bytes);
                        const missingHeader = spec.storage && code === 'MissingRequiredHeader'
                            ? knownMissingHeader(bytes)
                            : undefined;
                        reject(new RemoteError(status, stage, code, missingHeader));
                    }
                    else {
                        resolve(bytes);
                    }
                });
            });
        });
        const upload = (async () => {
            let sent = 0;
            const chunks = Buffer.isBuffer(spec.body) ? [spec.body] : spec.body;
            for await (const chunk of chunks) {
                checkAbort(signal);
                sent += chunk.length;
                if (sent > spec.length)
                    fail('File changed during the operation.');
                if (!request.write(chunk))
                    await once(request, 'drain', { signal });
            }
            if (sent !== spec.length)
                fail('File changed during the operation.');
            request.end();
        })();
        const [result] = await Promise.all([response, upload]);
        return result;
    }
    catch (error) {
        remoteFailure(error);
    }
    finally {
        local.abort();
        request.destroy();
    }
}
export function uploadHeaders(value, mime) {
    if (value === undefined || value === null)
        return { 'content-type': mime };
    if (typeof value !== 'object' || Array.isArray(value))
        fail('Invalid gateway upload headers.');
    const entries = Object.entries(value);
    if (entries.length > 30)
        fail('Invalid gateway upload headers.');
    const headers = { 'content-type': mime };
    for (const [name, content] of entries) {
        const key = name.toLowerCase();
        if (!/^(?:content-type|content-md5|digest|x-amz-[a-z0-9-]+|x-goog-[a-z0-9-]+|x-ms-[a-z0-9-]+)$/.test(key) ||
            typeof content !== 'string' ||
            content.length > 4096 ||
            /[^\x20-\x7e]/.test(content) ||
            (key === 'content-type' && content !== mime)) {
            fail('Unsafe gateway upload headers refused.');
        }
        headers[key] = content;
    }
    return headers;
}
