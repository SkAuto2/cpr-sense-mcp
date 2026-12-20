import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { checkAbort, fail } from './errors.js';

const audioMimes: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
};
const videoMimes: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
};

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

export function sameFileStats(a: BigIntStats, b: BigIntStats): boolean {
  return (
    a.isFile() &&
    b.isFile() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

export function validateLocalPath(
  path: string,
  platform: NodeJS.Platform = process.platform,
): void {
  if (/[\x00-\x1f\x7f]/.test(path)) fail('Use a valid regular local file path.');
  if (platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(path) || /[:<>"|?*]/.test(path.slice(2))) {
      fail('Use a drive-letter absolute local file path on Windows.');
    }
    const segments = path.slice(3).split(/[\\/]/);
    if (
      segments.some(
        segment =>
          !segment ||
          segment === '.' ||
          segment === '..' ||
          /[ .]$/.test(segment) ||
          /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i.test(
            segment.split('.')[0]!.replace(/[ .]+$/, ''),
          ),
      )
    ) {
      fail('Windows device names and ambiguous path segments are refused.');
    }
  } else if (!isAbsolute(path) || path.startsWith('\\\\')) {
    fail('Use an absolute regular local file path (or configure --root for relative paths).');
  }
}

export function isWithinRoot(rootDir: string, targetPath: string): boolean {
  const rel = relative(rootDir, targetPath);
  if (!rel) return false;
  return !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..');
}

export async function inspectFile(
  inputPath: string,
  kind: 'audio' | 'video',
  maximum: number,
  mime?: string,
  rootDir?: string,
): Promise<FileIdentity> {
  if (!inputPath || /[\x00-\x1f\x7f]/.test(inputPath)) {
    fail('Invalid file path.');
  }
  const candidate = rootDir && !isAbsolute(inputPath) ? resolve(rootDir, inputPath) : inputPath;
  validateLocalPath(candidate);

  const link = await lstat(candidate, { bigint: true }).catch(() =>
    fail('Target file does not exist or cannot be accessed.'),
  );
  if (link.isSymbolicLink() || !link.isFile()) {
    fail('Only regular local files are supported; symbolic links are refused.');
  }
  const canonical = await realpath(candidate).catch(() =>
    fail('Target file path could not be resolved.'),
  );
  validateLocalPath(canonical);

  let withinRoot = false;
  if (rootDir) {
    if (!isWithinRoot(rootDir, canonical)) {
      fail('Requested file lies outside the configured --root sandbox directory.');
    }
    withinRoot = true;
  }

  const identity = await stat(canonical, { bigint: true });
  if (!identity.isFile() || identity.size < 1n || identity.size > BigInt(maximum)) {
    fail('File is empty or exceeds the configured size limit.');
  }
  const accepted = kind === 'audio' ? audioMimes : videoMimes;
  const selected = mime ?? accepted[extname(canonical).toLowerCase()];
  if (!selected || !Object.values(accepted).includes(selected)) {
    fail(`Unsupported ${kind} MIME type or file extension.`);
  }
  const filename = basename(canonical);
  if (/[\x00-\x1f\x7f]/.test(filename)) fail('Unsafe filename refused.');

  return {
    requestedPath: inputPath,
    resolvedRequestedPath: candidate,
    path: canonical,
    filename,
    mime: selected,
    size: Number(identity.size),
    identity,
    withinRoot,
  };
}

export async function openAuthorized(
  file: FileIdentity,
  signal: AbortSignal,
  rootDir?: string,
): Promise<FileHandle> {
  checkAbort(signal);
  validateLocalPath(file.resolvedRequestedPath);
  validateLocalPath(file.path);
  const canonical = await realpath(file.resolvedRequestedPath);
  validateLocalPath(canonical);
  if (canonical !== file.path) fail('File changed after confirmation. Confirm the file again.');
  if (rootDir && !isWithinRoot(rootDir, canonical)) {
    fail('File escaped the configured --root sandbox directory.');
  }
  const link = await lstat(file.resolvedRequestedPath, { bigint: true });
  if (link.isSymbolicLink() || !sameFileStats(file.identity, link)) {
    fail('File changed after confirmation. Confirm the file again.');
  }
  const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    await verifyUnchanged(file, handle, signal);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function verifyUnchanged(
  file: FileIdentity,
  handle: FileHandle,
  signal: AbortSignal,
): Promise<void> {
  checkAbort(signal);
  if (!sameFileStats(file.identity, await handle.stat({ bigint: true }))) {
    fail('File changed during the operation. Retry with the updated file.');
  }
}

export async function validateMagic(
  file: FileIdentity,
  handle: FileHandle,
  signal: AbortSignal,
): Promise<void> {
  checkAbort(signal);
  const header = Buffer.alloc(Math.min(64, file.size));
  const { bytesRead } = await handle.read(header, 0, header.length, 0);
  const start = header.subarray(0, bytesRead);
  const ascii = (offset: number, text: string) =>
    start.subarray(offset, offset + text.length).equals(Buffer.from(text));
  let valid = false;
  switch (file.mime) {
    case 'audio/wav':
      valid = ascii(0, 'RIFF') && ascii(8, 'WAVE');
      break;
    case 'audio/mpeg':
      valid = ascii(0, 'ID3') || (start[0] === 0xff && ((start[1] ?? 0) & 0xe0) === 0xe0);
      break;
    case 'audio/flac':
      valid = ascii(0, 'fLaC');
      break;
    case 'audio/ogg':
      valid = ascii(0, 'OggS');
      break;
    case 'audio/aac':
      valid = start[0] === 0xff && ((start[1] ?? 0) & 0xf6) === 0xf0;
      break;
    case 'audio/mp4':
    case 'video/mp4':
    case 'video/quicktime':
      valid = ascii(4, 'ftyp');
      break;
    case 'audio/webm':
    case 'video/webm':
    case 'video/x-matroska':
      valid = start.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      break;
  }
  if (!valid) fail('File signature does not match the supported MIME type.');
  await verifyUnchanged(file, handle, signal);
}

export async function* originalBytes(
  file: FileIdentity,
  handle: FileHandle,
  signal: AbortSignal,
): AsyncGenerator<Buffer> {
  let position = 0;
  while (position < file.size) {
    checkAbort(signal);
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, file.size - position));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
    if (!bytesRead) fail('File changed during the operation.');
    position += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }
  await verifyUnchanged(file, handle, signal);
}
