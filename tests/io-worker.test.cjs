const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { BrowserController, upsertTarget } = require('../electron/browser.cjs');
const { SessionManager } = require('../electron/session-manager.cjs');
const { IoWorkerClient } = require('../electron/io-worker-client.cjs');

function fixture(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabline-worker-'));
  const ioWorker = new IoWorkerClient();
  context.after(async () => {
    await ioWorker.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, ioWorker };
}

test('worker copies browser profile directories while skipping transient lock files', async (context) => {
  const { directory, ioWorker } = fixture(context);
  const source = path.join(directory, 'source-profile');
  const destination = path.join(directory, 'dest-profile');
  fs.mkdirSync(path.join(source, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(source, 'Default', 'Preferences'), '{"ok":true}');
  fs.writeFileSync(path.join(source, 'SingletonLock'), 'lock');
  fs.writeFileSync(path.join(source, 'DevToolsActivePort'), '9222');

  const result = await ioWorker.copyBrowserDataDir(source, destination);
  assert.equal(result.copied, true);
  assert.deepEqual(result.skipped, []);
  assert.equal(fs.readFileSync(path.join(destination, 'Default', 'Preferences'), 'utf8'), '{"ok":true}');
  assert.equal(fs.existsSync(path.join(destination, 'SingletonLock')), false);
  assert.equal(fs.existsSync(path.join(destination, 'DevToolsActivePort')), false);
});

test('worker persists live updates before emitting change, coalesces rapid writes, and preserves folder metadata', async (context) => {
  const { directory, ioWorker } = fixture(context);
  const controller = new BrowserController(directory);
  controller.ioWorker = ioWorker;
  const id = randomUUID();
  controller.session = { id, name: 'Worker session', browser: 'chrome', startedAt: 100, endedAt: null, activityHistory: [], tabs: [] };

  let changes = 0;
  controller.on('change', () => {
    changes++;
    const onDisk = new BrowserController(directory).loadSession(id);
    assert.equal(onDisk.tabs[0].navigations.length >= 1, true);
  });

  for (let index = 0; index < 10; index++) {
    upsertTarget(controller.session, { type: 'page', targetId: 'tab-1', url: `https://example.com/${index}` }, 100 + index);
    controller.publish();
  }
  await controller.flushPersist();

  assert.ok(changes >= 1 && changes < 10, `expected coalesced changes, got ${changes}`);
  const storage = new BrowserController(directory);
  assert.equal(storage.loadSession(id).tabs[0].navigations.length, 10);

  // Folder edits saved on disk survive subsequent worker-thread autosaves.
  const folder = storage.createFolder('Work');
  storage.setSessionFolder(id, folder.id);
  controller.session.name = 'Updated worker session';
  controller.publish();
  await controller.flushPersist();
  assert.equal(controller.session.folderId, folder.id);
  assert.equal((await ioWorker.listSessions(directory))[0].folderId, folder.id);
});

test('worker lists, loads, reorders, exports, and deletes sessions with their profile directory', async (context) => {
  const { directory, ioWorker } = fixture(context);
  const manager = new SessionManager(directory, undefined, () => {}, ioWorker);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, id] of ids.entries()) {
    const controller = new BrowserController(directory);
    controller.session = { id, name: `Session ${index}`, browser: 'chrome', startedAt: 100 + index, endedAt: 200 + index, tabs: [] };
    controller.persist();
    fs.mkdirSync(path.join(directory, 'profiles', id), { recursive: true });
    fs.writeFileSync(path.join(directory, 'profiles', id, 'Cookies'), 'data');
  }

  const listed = await manager.listSessionsAsync();
  assert.deepEqual(listed.map((item) => item.id), [ids[2], ids[1], ids[0]]);

  await manager.reorderSessionAsync(ids[0], ids[2], true);
  const reordered = await manager.listSessionsAsync();
  assert.deepEqual(reordered.map((item) => item.id), [ids[0], ids[2], ids[1]]);

  const loaded = await manager.loadSessionAsync(ids[0]);
  assert.equal(loaded.name, 'Session 0');

  const exportFile = path.join(directory, 'export.json');
  await ioWorker.exportSession(exportFile, loaded);
  assert.equal(JSON.parse(fs.readFileSync(exportFile, 'utf8')).id, ids[0]);

  await manager.deleteSessionAsync(ids[0]);
  assert.equal((await manager.listSessionsAsync()).length, 2);
  assert.equal(fs.existsSync(path.join(directory, 'profiles', ids[0])), false);
});
