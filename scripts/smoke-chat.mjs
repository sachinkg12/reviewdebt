/** Disposable local smoke check. Scripted transport only; no paid or external calls. */
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir, endianness } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { ConversationService, ConversationRepository, EncryptedConversationStore, FileStateStore, analyzeChange } from '@reviewdebt/analysis';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url)), entry = resolve(root, 'packages/app/dist/index.js');
if (process.argv[2] === 'reopen') {
  const [directory, key, file, id] = process.argv.slice(3), analysis = JSON.parse(await readFile(file, 'utf8'));
  const repository = new ConversationRepository(new EncryptedConversationStore(new FileStateStore(directory), key));
  const thread = await repository.get({ repositoryId: analysis.repositoryId, scope: 'PR:smoke', baseRef: analysis.graph.baseRef, headRef: analysis.graph.headRef }, id);
  assert.equal(thread.turns.length, 2); assert.equal(thread.turns[1].status, 'complete'); await repository.delete(thread.binding, id);
  assert.equal((await repository.list(thread.binding)).length, 0); console.log('Encrypted conversation reopened and deleted in a separate process.');
} else {
  const directory = await mkdtemp(join(tmpdir(), 'reviewdebt-chat-smoke-'));
  try {
    const { writeFile, mkdir } = await import('node:fs/promises'); const repo = join(directory, 'source'); await mkdir(repo);
    const git = (...args) => { const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (result.status) throw new Error(result.stderr); return result.stdout.trim(); };
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(repo, 'old.ts'), 'export const value = "PRIVATE_FIXTURE_世界";\n'); git('add', '.'); git('commit', '-qm', 'before'); const before = git('rev-parse', 'HEAD');
    git('mv', 'old.ts', 'new.ts'); git('commit', '-qm', 'rename'); const analysis = await analyzeChange(repo, before, 'HEAD', 'Scripted smoke fixture');
    const key = randomBytes(32).toString('base64'), state = join(directory, 'state'), repository = new ConversationRepository(new EncryptedConversationStore(new FileStateStore(state), key)); let calls = 0;
    const service = new ConversationService(repository, () => ({ id: 'scripted/fixture', destination: 'offline smoke fixture', answer: async (request) => { calls++; return { answer: 'Scripted mechanics check only.', citations: request.sources.map((s) => ({ sourceId: s.id, startLine: s.startLine, endLine: s.startLine })), unknowns: ['Not a live model.'] }; } }));
    const thread = await service.create(analysis, 'PR:smoke', 'scripted', { remember: true });
    const first = await service.prepare(analysis, 'PR:smoke', thread.id, { question: 'Explain before the rename.', mode: 'selected', attachments: [{ kind: 'file', path: 'new.ts', side: 'before' }] }); assert.equal(calls, 0); assert.equal(first.sources[0].path, 'old.ts');
    await assert.rejects(service.send(analysis, 'PR:smoke', first.id, false)); await service.send(analysis, 'PR:smoke', first.id, true);
    const followup = await service.prepare(analysis, 'PR:smoke', thread.id, { question: 'Explain further.' }); assert.equal(followup.history.length, 2); await service.send(analysis, 'PR:smoke', followup.id, true); assert.equal(calls, 2);
    const record = (await readdir(join(state, 'conversations'))).find((s) => s.endsWith('.json')); assert.ok(!(await readFile(join(state, 'conversations', record), 'utf8')).includes('PRIVATE_FIXTURE'));
    const input = join(directory, 'analysis.json'); await writeFile(input, JSON.stringify(analysis));
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'reopen', state, key, input, thread.id], { cwd: root, encoding: 'utf8' }); assert.equal(child.status, 0, child.stderr); assert.match(child.stdout, /reopened and deleted/); await assert.rejects(repository.get(thread.binding, thread.id));
    const extensionId = 'a'.repeat(32), output = join(directory, 'native');
    const prepared = spawnSync(process.execPath, [entry, 'prepare-native-host', '--extension-id', extensionId, '--github-repository', 'fixture/app', '--repo', repo, '--out', output], { cwd: directory, encoding: 'utf8', env: { PATH: process.env.PATH } }); assert.equal(prepared.status, 0, prepared.stderr);
    const registration = JSON.parse(await readFile(join(output, 'org.reviewdebt.companion.json'), 'utf8')); assert.deepEqual(registration.allowed_origins, [`chrome-extension://${extensionId}/`]); assert.match(await readFile(registration.path, 'utf8'), /packages\/app\/dist\/index\.js/); assert.equal((await stat(registration.path)).mode & 0o777, 0o700);
    const native = spawn(process.execPath, [entry, 'native-host', `chrome-extension://${extensionId}/`, '--extension-id', extensionId, '--repo', repo], { cwd: directory, env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] });
    const payload = Buffer.from(JSON.stringify({ id: 'smoke', operation: 'status', data: {} })), header = Buffer.alloc(4); endianness() === 'LE' ? header.writeUInt32LE(payload.length) : header.writeUInt32BE(payload.length);
    const status = await new Promise((resolveStatus, reject) => { let bytes = Buffer.alloc(0); const timer = setTimeout(() => { native.kill(); reject(new Error('Native status timed out.')); }, 10000); native.once('error', reject); native.stdout.on('data', (chunk) => { bytes = Buffer.concat([bytes, chunk]); if (bytes.length < 4) return; const size = endianness() === 'LE' ? bytes.readUInt32LE(0) : bytes.readUInt32BE(0); if (bytes.length < size + 4) return; clearTimeout(timer); try { resolveStatus(JSON.parse(bytes.subarray(4, size + 4).toString('utf8'))); } catch (error) { reject(error); } }); native.stdin.write(Buffer.concat([header, payload])); });
    assert.equal(status.ok, true); assert.equal(status.id, 'smoke'); assert.equal(status.result.canRemember, false); native.stdin.end(); await new Promise((resolveExit) => native.once('exit', resolveExit));
    console.log(JSON.stringify({ status: 'passed', transport: 'offline scripted fixture', modelCalls: calls, renamedBeforePath: 'old.ts', encryptedCrossProcessReloadAndDeletion: true, preparedOnlyNotInstalled: true, packagedNativeFraming: true }, null, 2));
  } finally { await rm(directory, { recursive: true, force: true }); }
}
