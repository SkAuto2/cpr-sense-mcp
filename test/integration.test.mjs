import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { parseCodexConfigToml } from '../dist/toml.js';
import { loadConfig, parseCliArgs } from '../dist/config.js';
import { createServer } from '../dist/server.js';

const execFileAsync = promisify(execFile);

const wavBytes = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4),
  Buffer.from('WAVEfmt '),
  Buffer.alloc(32),
]);
const mp4Bytes = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from('ftypisom'),
  Buffer.alloc(40),
]);

test('parseCodexConfigToml extracts CPRS provider base_url, token, and top-level model', () => {
  const toml = `
    # Top-level Codex settings
    model = "gpt-5.4"
    model_provider = "cpr-main"

    [model_providers."cpr-main"]
    name = "CPRS"
    base_url = "https://cprs.example.com/v1" # trailing comment
    experimental_bearer_token = 'sk_test_single_key_123'

    [model_providers.other]
    base_url = "https://wrong.example.com/v1"
    experimental_bearer_token = "sk_wrong"
  `;
  const parsed = parseCodexConfigToml(toml);
  assert.equal(parsed.baseUrl, 'https://cprs.example.com/v1');
  assert.equal(parsed.bearerToken, 'sk_test_single_key_123');
  assert.equal(parsed.model, 'gpt-5.4');
});

test('pure local audio_read works directly by default without --root or elicitation, and --confirm enforces elicitation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cpr-sense-audio-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const audioPath = join(dir, 'clip.wav');
  await writeFile(audioPath, wavBytes);

  // 1. Default mode: no --root, no elicitation capability -> reads any local audio directly
  const defaultCfg = loadConfig(parseCliArgs([]), {});
  const defaultServer = createServer(defaultCfg);
  const [ct1, st1] = InMemoryTransport.createLinkedPair();
  const plainClient = new Client({ name: 'plain-client', version: '1.0.0' }, { capabilities: {} });
  await Promise.all([defaultServer.connect(st1), plainClient.connect(ct1)]);
  t.after(async () => {
    await plainClient.close();
    await defaultServer.close();
  });

  const tools = (await plainClient.listTools()).tools.map(x => x.name);
  assert.deepEqual(tools, ['audio_read']);

  const directRes = await plainClient.callTool({ name: 'audio_read', arguments: { path: audioPath } });
  assert.equal(directRes.isError, undefined);
  assert.deepEqual(directRes.content, [
    { type: 'audio', mimeType: 'audio/wav', data: wavBytes.toString('base64') },
  ]);

  // 2. Opt-in --confirm mode: triggers interactive elicitation
  const confirmCfg = loadConfig(parseCliArgs(['--confirm']), {});
  const confirmServer = createServer(confirmCfg);
  const [ct2, st2] = InMemoryTransport.createLinkedPair();
  const interactiveClient = new Client(
    { name: 'interactive-client', version: '1.0.0' },
    { capabilities: { elicitation: { form: {} } } },
  );
  let promptCount = 0;
  interactiveClient.setRequestHandler(ElicitRequestSchema, async () => {
    promptCount += 1;
    return { action: 'accept', content: { approve: true } };
  });

  await Promise.all([confirmServer.connect(st2), interactiveClient.connect(ct2)]);
  t.after(async () => {
    await interactiveClient.close();
    await confirmServer.close();
  });

  const confirmedRes = await interactiveClient.callTool({
    name: 'audio_read',
    arguments: { path: audioPath },
  });
  assert.equal(confirmedRes.isError, undefined);
  assert.equal(promptCount, 1);
});

test('full CPRS video upload, caching, --root relative path, --check CLI, and video_view flow', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cpr-sense-e2e-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const sandboxDir = join(dir, 'videos');
  await mkdir(sandboxDir);
  const outsideVideo = join(dir, 'outside.mp4');
  const insideVideo = join(sandboxDir, 'demo.mp4');
  await writeFile(outsideVideo, mp4Bytes);
  await writeFile(insideVideo, mp4Bytes);

  const views = [];
  let uploadCount = 0;
  let confirmAttempts = 0;
  let failNextViewUnavailable = false;
  let port = 0;

  const mockCprs = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    res.setHeader('content-type', 'application/json');

    if (req.url === '/storage/blob_1') {
      // Must NOT carry CPRS Authorization header to storage!
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-ms-blob-type'], 'BlockBlob');
      uploadCount += 1;
      res.statusCode = 201;
      res.end('');
      return;
    }

    assert.equal(req.headers.authorization, 'Bearer sk_single_key');

    if (req.url === '/v1/openai/backend-api/files') {
      const parsed = JSON.parse(bodyText);
      assert.equal(parsed.file_name, 'demo.mp4');
      assert.equal(parsed.codex_model, 'gpt-5.4');
      assert.equal(parsed.codex_connector_id, 'connector_openai_video_tool');
      res.end(
        JSON.stringify({
          file_id: 'file_vid_001',
          upload_url: `http://127.0.0.1:${port}/storage/blob_1`,
        }),
      );
      return;
    }

    if (req.url === '/v1/openai/backend-api/files/file_vid_001/uploaded') {
      confirmAttempts += 1;
      if (confirmAttempts === 1) {
        res.end(JSON.stringify({ status: 'retry' }));
      } else {
        res.end(
          JSON.stringify({
            status: 'success',
            download_url: 'https://storage.example.com/signed-download',
          }),
        );
      }
      return;
    }

    if (req.url === '/v1/openai/backend-api/ps/mcp') {
      const rpc = JSON.parse(bodyText);
      if (rpc.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                { name: 'video_understanding.get_metadata' },
                { name: 'video_understanding.video_view' },
              ],
            },
          }),
        );
        return;
      }
      if (rpc.method === 'tools/call' && rpc.params.name === 'video_understanding.get_metadata') {
        assert.equal(rpc.params.arguments.path.file_id, 'file_vid_001');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    duration_seconds: 12.5,
                    width: 1920,
                    height: 1080,
                    has_audio: true,
                    source_ref: 'sediment://file_vid_001',
                  }),
                },
              ],
            },
          }),
        );
        return;
      }
      if (rpc.method === 'tools/call' && rpc.params.name === 'video_understanding.video_view') {
        if (failNextViewUnavailable) {
          failNextViewUnavailable = false;
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { code: 'video_file_unavailable' } }));
          return;
        }
        assert.equal(rpc.params.arguments.source_ref, 'sediment://file_vid_001');
        const args = rpc.params.arguments;
        views.push(args);
        if (!args.modalities.length || args.resolution !== undefined) {
          const content = [{ type: 'text', text: JSON.stringify({ next_cursor: args.cursor ? null : 'page2' }) }];
          if (args.modalities.includes('frames')) {
            for (let n = 0; n < 61; n++) {
              content.push({ type: 'image', mimeType: 'image/png', data: 'YQ==' });
            }
          }
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content } }));
          return;
        }
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                { type: 'text', text: 'Frame at 0.0s' },
                {
                  type: 'image',
                  mimeType: 'image/png',
                  data: Buffer.from('pngdata!').toString('base64'),
                },
                {
                  type: 'audio',
                  mimeType: 'audio/wav',
                  data: wavBytes.toString('base64'),
                },
              ],
            },
          }),
        );
        return;
      }
    }

    res.statusCode = 404;
    res.end('{}');
  });

  mockCprs.listen(0, '127.0.0.1');
  await once(mockCprs, 'listening');
  port = mockCprs.address().port;
  t.after(() => new Promise(r => mockCprs.close(r)));

  const configTomlPath = join(dir, 'config.toml');
  await writeFile(
    configTomlPath,
    `model = "gpt-5.4"\nmodel_provider = "cprs"\n\n[model_providers.cprs]\nbase_url = "http://127.0.0.1:${port}/v1"\nexperimental_bearer_token = "sk_single_key"\n`,
  );

  // 1. Test CLI --check with --config
  const { stdout } = await execFileAsync(process.execPath, [
    resolve('dist/cli.js'),
    '--config',
    configTomlPath,
    '--root',
    sandboxDir,
    '--check',
  ]);
  assert.equal(stdout.trim(), 'OK: audio_read, video_get_metadata, video_view');

  // 2. Test non-elicitation client using --root sandbox
  const cfg = loadConfig(
    parseCliArgs(['--config', configTomlPath, '--root', sandboxDir]),
    { POLL_INTERVAL_MS: '10' },
  );
  const mcpServer = createServer(cfg, { allowHttpStorageLoopback: true });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  // Client without elicitation capability!
  const client = new Client({ name: 'non-interactive-codex', version: '1.0.0' }, { capabilities: {} });
  await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
  });

  // Path outside --root must be refused
  const blocked = await client.callTool({
    name: 'video_get_metadata',
    arguments: { path: outsideVideo },
  });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /outside the configured --root/);
  assert.equal(uploadCount, 0);

  // Relative path inside --root succeeds
  const meta1 = await client.callTool({
    name: 'video_get_metadata',
    arguments: { path: 'demo.mp4' },
  });
  assert.equal(meta1.isError, undefined);
  assert.equal(uploadCount, 1);
  const header1 = JSON.parse(meta1.content[0].text);
  assert.equal(header1.video_id, 'file_vid_001');
  assert.equal(header1.source_ref, 'sediment://file_vid_001');
  assert.equal(header1.cached, false);

  // Second call on unchanged file hits cache without re-uploading
  const meta2 = await client.callTool({
    name: 'video_get_metadata',
    arguments: { path: 'demo.mp4' },
  });
  assert.equal(uploadCount, 1);
  assert.equal(JSON.parse(meta2.content[0].text).cached, true);

  // 3. video_view works with muxsense-style video_id + start_seconds/end_seconds
  const view1 = await client.callTool({
    name: 'video_view',
    arguments: {
      video_id: 'file_vid_001',
      start_seconds: 0,
      end_seconds: 4,
      fps: 1,
    },
  });
  assert.equal(view1.isError, undefined);
  assert.equal(view1.content.length, 3);
  assert.equal(view1.content[1].type, 'image');
  assert.equal(view1.content[2].type, 'audio');

  const view = options => client.callTool({
    name: 'video_view',
    arguments: { video_id: 'file_vid_001', ...options },
  });
  const long = { start: 20, end: 10820, fps: 0.01, resolution: 720, modalities: ['frames'] };
  const first = await view(long);
  assert.equal(first.content.filter(b => b.type === 'image').length, 61);
  const cursor = JSON.parse(first.content[0].text).next_cursor;
  const next = await view({ ...long, cursor });
  assert.equal(JSON.parse(next.content[0].text).next_cursor, null);
  assert.deepEqual(views.at(-1), { ...long, cursor: 'page2', source_ref: 'sediment://file_vid_001' });
  const bounds = { width: 2048, height: 16 };
  assert.equal((await view({ end: 2, fps: 60, resolution: bounds })).isError, undefined);
  assert.deepEqual(views.at(-1).resolution, bounds);
  assert.equal(views.at(-1).fps, 60);
  assert.equal((await view({ modalities: [] })).content.length, 1);
  assert.deepEqual(views.at(-1), { source_ref: 'sediment://file_vid_001', start: 0, fps: 1, modalities: [] });
  const count = views.length;
  for (const bad of [
    { end: 10801 }, { start: 1, end: 1 }, { fps: 0 }, { fps: 61 },
    { resolution: 15 }, { resolution: 2049 }, { resolution: { width: 1280 } },
    { cursor: 'x'.repeat(97) }, { modalities: ['audio', 'audio'] },
    { start_seconds: 2, start: 3 },
  ]) {
    assert.equal((await view(bad)).isError, true);
  }
  assert.equal(views.length, count);

  // 4. video_file_unavailable evicts cache so next video_get_metadata re-uploads cleanly
  failNextViewUnavailable = true;
  const expiredView = await client.callTool({
    name: 'video_view',
    arguments: {
      source_ref: 'sediment://file_vid_001',
      start: 0,
      end: 2,
    },
  });
  assert.equal(expiredView.isError, true);
  assert.match(expiredView.content[0].text, /video_file_unavailable/);

  const meta3 = await client.callTool({
    name: 'video_get_metadata',
    arguments: { path: 'demo.mp4' },
  });
  assert.equal(uploadCount, 2);
  assert.equal(JSON.parse(meta3.content[0].text).cached, false);
});
