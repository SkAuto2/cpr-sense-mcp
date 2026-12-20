import { DEFAULT_MCP_OUTPUT_BYTES } from './config.js';
export function outputLimit(config) {
    return config.maxMcpOutputBytes ?? DEFAULT_MCP_OUTPUT_BYTES;
}
export function responseBytes(result, requestId) {
    return Buffer.byteLength(JSON.stringify({ result, jsonrpc: '2.0', id: requestId }) + '\n', 'utf8');
}
export function audioResponseBytes(size, mime, requestId) {
    const empty = { content: [{ type: 'audio', mimeType: mime, data: '' }] };
    return responseBytes(empty, requestId) + 4 * Math.ceil(size / 3);
}
export function boundResult(result, requestId, limit, message) {
    if (responseBytes(result, requestId) <= limit)
        return result;
    const error = { isError: true, content: [{ type: 'text', text: message }] };
    if (responseBytes(error, requestId) <= limit)
        return error;
    const short = {
        isError: true,
        content: [{ type: 'text', text: 'Output too large. Retry smaller.' }],
    };
    if (responseBytes(short, requestId) <= limit)
        return short;
    return { isError: true, content: [] };
}
