const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { startAppUpdates } = require('../electron/app-updates.cjs');

test('checks and downloads one stable update at a time and waits before installing it', async (t) => {
  const updater = new EventEmitter();
  const changes = [];
  const installs = [];
  let finishDownload;
  let checkCount = 0;
  updater.checkForUpdates = async () => {
    checkCount++;
    updater.emit('update-available', { version: '0.1.12' });
    return { downloadPromise: new Promise((resolve) => {
      finishDownload = () => { updater.emit('update-downloaded', { version: '0.1.12' }); resolve(); };
    }) };
  };
  updater.quitAndInstall = (...options) => installs.push(options);
  const updates = startAppUpdates(updater, () => changes.push(updates.status));
  t.after(() => updates.dispose());

  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.disableWebInstaller, true);
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  updates.restart();
  const first = updates.check();
  assert.equal(updates.check(), first);
  await Promise.resolve();
  assert.equal(updates.status, 'downloading');
  updates.restart();
  assert.deepEqual(installs, []);
  finishDownload();
  assert.deepEqual(await first, { status: 'ready', version: '0.1.12' });
  assert.deepEqual(await updates.check(), { status: 'ready', version: '0.1.12' });
  assert.equal(checkCount, 1);
  assert.deepEqual(changes, ['checking', 'downloading', 'ready']);

  updates.restart();
  updates.restart();
  assert.deepEqual(installs, [[true, true]]);
  updates.deferInstall();
  assert.equal(updater.autoInstallOnAppQuit, false, 'a failed session save can cancel install-on-quit');
});

test('can retry a failed update check and detect that the app is current', async (t) => {
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => { throw new Error('Unavailable'); };
  const updates = startAppUpdates(updater, () => {});
  t.after(() => updates.dispose());
  assert.deepEqual(await updates.check(), { status: 'error' });
  assert.equal(updates.status, 'idle');

  updater.checkForUpdates = async () => ({ downloadPromise: null });
  assert.deepEqual(await updates.check(), { status: 'current', version: null });
  assert.equal(updates.status, 'idle');
});
