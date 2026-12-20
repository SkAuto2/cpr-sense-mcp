import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from './config.js';
import { checkAbort, fail, RemoteError } from './errors.js';
import { originalBytes, sameFileStats, type FileIdentity } from './media.js';
import { requestBytes, uploadHeaders, validateDestination } from './network.js';

export type MediaContent = Extract<
  CallToolResult['content'][number],
  { type: 'text' | 'image' | 'audio' }
>;

export const VIDEO_METADATA_TOOL = 'video_understanding.get_metadata';
export const VIDEO_VIEW_TOOL = 'video_understanding.video_view';
const FILE_CACHE_TTL_MS = 50 * 60 * 1000;
const MAX_CACHE_ENTRIES = 64;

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
  end: number;
  fps: number;
  modalities: ('frames' | 'audio')[];
  cursor?: string;
}

export function normalizeFileId(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed.startsWith('sediment://')
    ? trimmed.slice('sediment://'.length)
    : trimmed;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(stripped)) {
    fail('Invalid video_id or source_ref format.');
  }
  return stripped;
}

export function sampleCount(start: number, end: number, fps: number): number {
  if (end <= start) return 0;
  const samples = (end - start) * fps;
  const nearest = Math.round(samples);
  const roundoff =
    Number.EPSILON * Math.max(1, Math.abs(samples), Math.abs(start) * fps, Math.abs(end) * fps) * 8;
  return Math.max(
    1,
    Math.ceil(nearest > 0 && Math.abs(samples - nearest) <= roundoff ? nearest : samples),
  );
}

function usesAwsOrGcsSigning(url: URL, headers: ReturnType<typeof uploadHeaders>): boolean {
  const providerKey = /^(?:x-(?:amz|goog)-|awsaccesskeyid$|googleaccessid$)/i;
  return (
    Object.keys(headers).some(key => providerKey.test(key)) ||
    [...url.searchParams.keys()].some(key => providerKey.test(key))
  );
}

function asObject(value: unknown, msg = 'Invalid CPRS gateway JSON response.'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(msg);
  return value as Record<string, unknown>;
}

function sanitizeMcpContent(rawContent: unknown, allowedModalities?: ('frames' | 'audio')[]): MediaContent[] {
  if (!Array.isArray(rawContent) || rawContent.length === 0 || rawContent.length > 256) {
    fail('CPRS video tool did not return valid MCP content blocks.');
  }
  const supportedImageMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const supportedAudioMimes = [
    'audio/wav',
    'audio/mpeg',
    'audio/flac',
    'audio/ogg',
    'audio/aac',
    'audio/mp4',
    'audio/webm',
  ];

  const out: MediaContent[] = [];
  let frameCount = 0;

  for (const item of rawContent) {
    const entry = asObject(item, 'Invalid MCP content block from upstream.');
    if (entry.type === 'text') {
      if (typeof entry.text !== 'string' || entry.text.length > 512 * 1024) {
        fail('Invalid text block returned by video tool.');
      }
      out.push({ type: 'text', text: entry.text });
      continue;
    }

    if (entry.type === 'image' || entry.type === 'audio') {
      if (allowedModalities) {
        if (entry.type === 'image' && !allowedModalities.includes('frames')) {
          fail('Upstream returned unrequested image frames.');
        }
        if (entry.type === 'audio' && !allowedModalities.includes('audio')) {
          fail('Upstream returned unrequested audio chunks.');
        }
      }
      if (entry.type === 'image') {
        frameCount += 1;
        if (frameCount > 60) {
          fail('Upstream returned more than 60 frames in a single segment.');
        }
      }
      const data = entry.data;
      const mimeType = entry.mimeType;
      if (
        typeof data !== 'string' ||
        data.length === 0 ||
        /[^A-Za-z0-9+/=]/.test(data) ||
        typeof mimeType !== 'string'
      ) {
        fail('Upstream returned invalid inline Base64 media.');
      }
      const allowedMimes = entry.type === 'image' ? supportedImageMimes : supportedAudioMimes;
      if (!allowedMimes.includes(mimeType)) {
        fail(`Unsupported upstream ${entry.type} MIME type: ${mimeType}`);
      }
      out.push({
        type: entry.type,
        mimeType,
        data,
      });
      continue;
    }

    fail('Upstream returned an unsupported MCP content block type.');
  }

  return out;
}

export class CprsVideoClient {
  private readonly cache = new Map<string, CachedUpload>();

  constructor(
    private readonly config: Config,
    private readonly allowHttpStorageLoopback = false,
  ) {}

  get enabled(): boolean {
    return Boolean(this.config.backendApiBase && this.config.apiKey);
  }

  lookupCached(file: FileIdentity): CachedUpload | undefined {
    const entry = this.cache.get(file.path);
    if (!entry) return undefined;
    if (
      Date.now() - entry.cachedAtMs >= FILE_CACHE_TTL_MS ||
      !sameFileStats(entry.stats, file.identity)
    ) {
      this.cache.delete(file.path);
      return undefined;
    }
    return entry;
  }

  evictByFileId(fileId: string): void {
    for (const [key, entry] of this.cache.entries()) {
      if (entry.fileId === fileId) {
        this.cache.delete(key);
      }
    }
  }

  private endpointUrl(subpath: string): URL {
    if (!this.enabled) {
      fail('Video tools require CPRS configuration (--config or CPR_BASE_URL + CPR_API_KEY).');
    }
    return new URL(`${this.config.backendApiBase!}${subpath}`);
  }

  private async postJson(subpath: string, payload: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
    const data = Buffer.from(JSON.stringify(payload), 'utf8');
    const bytes = await requestBytes(
      this.endpointUrl(subpath),
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.apiKey!}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: data,
        length: data.length,
      },
      this.config,
      signal,
      this.allowHttpStorageLoopback,
    );
    try {
      return asObject(JSON.parse(bytes.toString('utf8')));
    } catch {
      fail('CPRS gateway returned malformed JSON.');
    }
  }

  private async rpc(method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const reply = await this.postJson(
      '/ps/mcp',
      {
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      },
      signal,
    );
    if ('error' in reply && reply.error !== undefined && reply.error !== null) {
      fail(`CPRS video MCP ${method} failed; check account video tool permissions.`);
    }
    const result = asObject(reply.result, `CPRS video MCP ${method} returned invalid result.`);
    if (result.isError === true) {
      fail(`Upstream video tool ${String(params.name ?? method)} returned a tool error.`);
    }
    return result;
  }

  async checkTools(signal: AbortSignal): Promise<string[]> {
    const result = await this.rpc('tools/list', {}, signal);
    if (!Array.isArray(result.tools)) {
      fail('CPRS ps/mcp tools/list did not return a tools array.');
    }
    const names = new Set<string>();
    for (const tool of result.tools) {
      if (tool && typeof tool === 'object' && 'name' in tool && typeof tool.name === 'string') {
        names.add(tool.name);
      }
    }
    for (const required of [VIDEO_METADATA_TOOL, VIDEO_VIEW_TOOL]) {
      if (!names.has(required)) {
        fail(`CPRS gateway account does not expose ${required}.`);
      }
    }
    return [VIDEO_METADATA_TOOL, VIDEO_VIEW_TOOL];
  }

  async createTicket(
    file: FileIdentity,
    signal: AbortSignal,
  ): Promise<{ fileId: string; uploadUrl: URL; uploadHeaders: ReturnType<typeof uploadHeaders> }> {
    const created = await this.postJson(
      '/files',
      {
        file_name: file.filename,
        file_size: file.size,
        use_case: 'codex',
        codex_model: this.config.model,
        codex_connector_id: 'connector_openai_video_tool',
        codex_action_name: 'get_metadata',
      },
      signal,
    );
    const fileId = normalizeFileId(String(created.file_id ?? ''));
    if (typeof created.upload_url !== 'string' || !created.upload_url) {
      fail('CPRS /files did not return a valid signed upload_url.');
    }
    let uploadUrl: URL;
    try {
      uploadUrl = new URL(created.upload_url);
    } catch {
      fail('CPRS /files returned an unparseable upload_url.');
    }
    validateDestination(uploadUrl, true, this.allowHttpStorageLoopback);
    const headers = uploadHeaders(created.upload_headers, file.mime);
    if (!usesAwsOrGcsSigning(uploadUrl, headers) && !headers['x-ms-blob-type']) {
      headers['x-ms-blob-type'] = 'BlockBlob';
    }
    return { fileId, uploadUrl, uploadHeaders: headers };
  }

  async streamUpload(
    file: FileIdentity,
    handle: FileHandle,
    ticket: Awaited<ReturnType<CprsVideoClient['createTicket']>>,
    signal: AbortSignal,
  ): Promise<void> {
    const headers = { ...ticket.uploadHeaders };
    if (!usesAwsOrGcsSigning(ticket.uploadUrl, headers) && !headers['x-ms-client-request-id']) {
      headers['x-ms-client-request-id'] = randomUUID();
    }
    await requestBytes(
      ticket.uploadUrl,
      {
        method: 'PUT',
        headers,
        body: originalBytes(file, handle, signal),
        length: file.size,
        storage: true,
      },
      this.config,
      signal,
      this.allowHttpStorageLoopback,
    );
  }

  async confirmAndFetchMetadata(
    file: FileIdentity,
    fileId: string,
    signal: AbortSignal,
  ): Promise<MediaContent[]> {
    const deadline = Date.now() + this.config.processingTimeoutMs;
    let downloadUrl: string | undefined;
    while (true) {
      checkAbort(signal);
      const ack = await this.postJson(`/files/${encodeURIComponent(fileId)}/uploaded`, {}, signal);
      if (ack.status === 'success') {
        if (typeof ack.download_url !== 'string' || !ack.download_url) {
          fail('CPRS upload confirmation succeeded without download_url.');
        }
        downloadUrl = ack.download_url;
        break;
      }
      if (ack.status !== 'retry') {
        fail('CPRS upload confirmation rejected the uploaded file.');
      }
      if (Date.now() >= deadline) {
        fail('Timed out waiting for CPRS upload confirmation.');
      }
      await delay(
        Math.min(this.config.pollIntervalMs, Math.max(10, deadline - Date.now())),
        undefined,
        { signal },
      );
    }

    const result = await this.rpc(
      'tools/call',
      {
        name: VIDEO_METADATA_TOOL,
        arguments: {
          path: {
            file_id: fileId,
            download_url: downloadUrl,
          },
        },
      },
      signal,
    );
    const upstreamBlocks = sanitizeMcpContent(result.content);
    const sourceRef = `sediment://${fileId}`;

    while (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (!oldest) break;
      this.cache.delete(oldest);
    }
    this.cache.set(file.path, {
      stats: file.identity,
      fileId,
      sourceRef,
      metadataContent: upstreamBlocks,
      cachedAtMs: Date.now(),
    });

    return [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'ready',
          video_id: fileId,
          source_ref: sourceRef,
          cached: false,
        }),
      },
      ...upstreamBlocks,
    ];
  }

  async viewSegment(input: VideoViewInput, signal: AbortSignal): Promise<MediaContent[]> {
    const duration = input.end - input.start;
    if (
      !Number.isFinite(input.start) ||
      !Number.isFinite(input.end) ||
      input.start < 0 ||
      duration <= 0 ||
      duration > this.config.maxClipSeconds
    ) {
      fail(
        `Request a positive video segment within ${this.config.maxClipSeconds} seconds (0 <= start < end).`,
      );
    }
    if (
      !Number.isFinite(input.fps) ||
      input.fps <= 0 ||
      input.fps > 30 ||
      sampleCount(input.start, input.end, input.fps) > 60
    ) {
      fail('Use 0 < fps <= 30 and at most 60 requested frames per segment.');
    }

    const args: Record<string, unknown> = {
      source_ref: input.sourceRef,
      start: input.start,
      end: input.end,
      fps: input.fps,
      modalities: input.modalities,
    };
    if (input.cursor) {
      args.cursor = input.cursor;
    }

    try {
      const result = await this.rpc(
        'tools/call',
        {
          name: VIDEO_VIEW_TOOL,
          arguments: args,
        },
        signal,
      );
      return sanitizeMcpContent(result.content, input.modalities);
    } catch (err) {
      if (err instanceof RemoteError && err.code === 'video_file_unavailable') {
        this.evictByFileId(input.fileId);
      }
      throw err;
    }
  }
}
