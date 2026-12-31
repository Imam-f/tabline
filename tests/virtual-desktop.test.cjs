const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { test } = require('node:test');

test('a broken helper pipe settles pending requests and the next request starts a new helper', { skip: process.platform !== 'win32' }, async (t) => {
  function helper(write) {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stdin = new Writable({ write });
    child.kill = () => {
      child.stdout.end();
      child.emit('exit');
    };
    return child;
  }

  let failWrite;
  const first = helper((_chunk, _encoding, callback) => { failWrite = callback; });
  const desktopId = 'ae509086-5ca9-4c25-8f95-589d3c07b48a';
  const second = helper((chunk, _encoding, callback) => {
    const { id } = JSON.parse(chunk);
    second.stdout.write(`${JSON.stringify({ id, desktopId, desktopIds: [desktopId] })}\n`);
    callback();
  });
  const children = [first, second];
  const spawn = t.mock.method(childProcess, 'spawn', () => children.shift());
  const { VirtualDesktopResolver } = require('../electron/virtual-desktop.cjs');
  const resolver = new VirtualDesktopResolver();
  t.after(() => resolver.dispose());

  const bounds = { left: 0, top: 0, width: 500, height: 300 };
  const pending = [resolver.resolve('1', 123, bounds), resolver.moveIndex('1', 123, bounds, 0)];
  failWrite(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  assert.deepEqual(await Promise.all(pending), ['unknown', false]);
  assert.equal(spawn.mock.callCount(), 1);

  assert.equal(await resolver.resolve('1', 123, bounds), desktopId);
  assert.equal(resolver.index(desktopId), 0);
  assert.equal(spawn.mock.callCount(), 2);
});
