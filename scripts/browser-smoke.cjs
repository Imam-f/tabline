// Real-browser integration check: uses an isolated, temporary profile and local fixture pages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { BrowserController, detectBrowsers } = require('../electron/browser.cjs');

const waitFor = async (predicate, label, timeout = 20000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

(async () => {
  const browser = detectBrowsers().find((item) => item.path);
  const executable = process.env.TABLINE_BROWSER_PATH || browser?.path;
  if (!executable) throw new Error('Install Chrome/Helium or set TABLINE_BROWSER_PATH to run the real-browser smoke test.');
  const tempParent = process.env.TABLINE_TEST_TEMP || os.tmpdir();
  const dataDir = fs.mkdtempSync(path.join(tempParent, 'tabline-smoke-'));
  const controller = new BrowserController(dataDir);
  const attached = new BrowserController(path.join(dataDir, 'attached'));
  const server = http.createServer((request, response) => {
    if (request.url === '/icon.svg') {
      response.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#138747"/></svg>');
      return;
    }
    const name = request.url === '/child' ? 'Child tab' : request.url === '/next' ? 'Next page' : 'Parent tab';
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<html><head><title>${name}</title><link rel="icon" href="/icon.svg" type="image/svg+xml"></head><body style="margin:0;background:#eef3e3;font:24px system-ui;padding:60px"><h1>${name}</h1><p>Tabline real-browser integration fixture.</p><a href="/child" target="_blank" rel="opener">Open child</a></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await controller.launch({ browser: browser?.id || 'chrome', executable, name: 'Integration test', url: base });
    assert.equal(controller.status, 'live');
    let companion = null;
    try { companion = await waitFor(async () => {
      const targets = (await controller.client.send('Target.getTargets')).targetInfos.filter((target) => target.type === 'service_worker' && target.url.startsWith('chrome-extension://'));
      for (const target of targets) {
        const { sessionId } = await controller.client.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
        const result = await controller.client.send('Runtime.evaluate', { expression: 'chrome.runtime.getManifest().name', returnByValue: true }, sessionId).catch(() => null);
        await controller.client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
        if (result?.result?.value === 'Tabline companion') return target;
      }
      return null;
    }, 'Tabline companion extension'); } catch (error) {
      if (process.env.TABLINE_REQUIRE_COMPANION === '1') throw error;
      console.warn('SKIP: this branded Chrome build rejected --load-extension; tab-group metadata requires Helium/Chromium or a manually installed companion.');
    }
    if (companion) assert.ok(companion.url.startsWith('chrome-extension://'), 'Tabline companion extension should be installed in the managed browser');
    const parent = await waitFor(() => controller.session.tabs.find((tab) => tab.title === 'Parent tab'), 'initial tab');
    await attached.attach({ browser: browser?.id || 'chrome', name: 'Existing browser' }, controller.client.url);
    assert.equal(attached.session.connectionMode, 'attached');
    assert.ok(attached.session.tabs.some((tab) => tab.id === parent.id), 'attachment discovers the already open page');
    await attached.capture(parent.id);
    assert.ok(attached.session.tabs.find((tab) => tab.id === parent.id).thumbnail?.startsWith('data:image/jpeg;base64,'));
    await attached.stop();
    if (companion) {
      controller.companionTargets.clear();
      await controller.configureCompanion(companion.targetId);
      const popup = await controller.client.send('Target.createTarget', { url: new URL('popup.html', companion.url).href });
      const popupSession = await controller.client.send('Target.attachToTarget', { targetId: popup.targetId, flatten: true });
      const popupEvaluate = async (expression) => {
        const result = await controller.client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, popupSession.sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
        return result.result.value;
      };
      await waitFor(() => popupEvaluate(`!!document.getElementById('disable-freezing') && !document.getElementById('disable-freezing').disabled && document.getElementById('reconnect').hidden && document.getElementById('title').textContent !== 'Checking this tab...'`), 'companion popup connected to its session bridge');
      assert.equal(await popupEvaluate(`document.getElementById('error').hidden`), true, 'popup must not show a fetch failure');
      await popupEvaluate(`document.getElementById('disable-freezing').click()`);
      await waitFor(() => !controller.freezingEnabled(), 'popup disables freezing in the backend');
      await waitFor(() => popupEvaluate(`!document.getElementById('disable-freezing').disabled`), 'popup setting saved');
      await popupEvaluate(`document.getElementById('disable-freezing').click()`);
      await waitFor(() => controller.freezingEnabled(), 'popup re-enables freezing in the backend');
      await controller.client.send('Target.closeTarget', { targetId: popup.targetId });
    }
    assert.ok((await controller.client.send('Target.getTargets')).targetInfos.some((tab) => tab.targetId === parent.id), 'disconnect must leave the browser and its tabs open');
    assert.ok(attached.loadSession(attached.session.id).endedAt, 'attachment timeline persists on disconnect');
    await waitFor(() => parent.windowId, 'initial browser window ID');
    await waitFor(() => controller.session.activityHistory?.some((activity) => activity.windows.some((window) => window.tabId === parent.id)), 'active tab snapshot');
    const { sessionId } = await controller.client.send('Target.attachToTarget', { targetId: parent.id, flatten: true });
    const automation = await controller.client.send('Runtime.evaluate', { expression: 'navigator.webdriver', returnByValue: true }, sessionId);
    assert.equal(automation.result.value, false, 'managed browser should not be in Chrome automation mode');
    await controller.client.send('Runtime.evaluate', { expression: `window.open('${base}/child', '_blank')`, userGesture: true }, sessionId);
    const child = await waitFor(() => controller.session.tabs.find((tab) => tab.title === 'Child tab'), 'child tab');
    assert.equal(child.openerId, parent.id, 'child tab should retain its opener');
    assert.ok(child.windowId, 'child tab should retain a browser window ID');
    const secondWindow = await controller.client.send('Target.createTarget', { url: `${base}/next`, newWindow: true });
    const separateWindowTab = await waitFor(() => controller.session.tabs.find((tab) => tab.id === secondWindow.targetId && tab.windowId), 'second browser window');
    assert.notEqual(separateWindowTab.windowId, parent.windowId, 'separate browser windows should produce separate timeline groups');
    await waitFor(() => controller.session.activityHistory.some((activity) => activity.windows.some((window) => window.tabId === separateWindowTab.id)), 'second window active tab snapshot');
    assert.ok(parent.windowHistory.length >= 1, 'window assignment should be recorded without page activity');
    await controller.capture(child.id);
    assert.ok(child.thumbnail?.startsWith('data:image/jpeg;base64,'), 'captures real tab thumbnail');
    assert.ok(child.thumbnail.length > 1000, 'thumbnail has image content');
    if (companion) {
      await controller.focusTab(parent.id);
      await waitFor(() => Number.isInteger(child.extensionTabId), 'browser tab binding before discard');
      const { sessionId: workerSession } = await controller.client.send('Target.attachToTarget', { targetId: companion.targetId, flatten: true });
      try {
        const { result } = await controller.client.send('Runtime.evaluate', {
          expression: `chrome.tabs.discard(${child.extensionTabId}).then(tab => tab.discarded)`, awaitPromise: true, returnByValue: true,
        }, workerSession);
        assert.equal(result.value, true, 'the browser discarded the background tab');
        await waitFor(() => child.discarded && !child.closedAt, 'discarded tab keeps its timeline entry');
        const thumbnailAt = child.thumbnailAt;
        assert.equal(await controller.capture(child.id), child.thumbnail, 'discarded tab returns its saved screenshot');
        assert.equal(child.thumbnailAt, thumbnailAt);
        assert.equal(controller.session.tabs.filter((tab) => tab.url === `${base}/child`).length, 1, 'a replaced target does not duplicate the tab');
        const state = await controller.client.send('Runtime.evaluate', {
          expression: `chrome.tabs.get(${child.extensionTabId}).then(tab => tab.discarded)`, awaitPromise: true, returnByValue: true,
        }, workerSession);
        assert.equal(state.result.value, true, 'capturing did not wake the discarded tab');
        await controller.focusTab(child.id);
        await waitFor(() => !child.discarded && !child.closedAt, 'tracking resumes in the same row after waking');
        assert.equal(child.navigations.length, 1, 'discarding and waking does not add a visit to the same URL');
      } finally {
        await controller.client.send('Target.detachFromTarget', { sessionId: workerSession }).catch(() => {});
      }
    }
    await controller.client.send('Page.navigate', { url: `${base}/next` }, sessionId);
    await waitFor(() => parent.url === `${base}/next`, 'navigation');
    assert.ok(parent.navigations.length >= 2, 'navigation history should grow');
    await controller.focusTab(parent.id);
    if (companion) {
      const favicon = await waitFor(() => parent.favicon, 'the companion caches the original tab icon');
      await controller.freezeTabById(parent.id);
      await waitFor(() => parent.frozen, 'frozen snapshot navigation');
      assert.equal(parent.favicon, favicon, 'the timeline keeps the cached icon');
      const { result } = await controller.client.send('Runtime.evaluate', { expression: `
        (async () => {
          const image = new Image();
          image.src = document.querySelector('link[rel="icon"]').href;
          await image.decode();
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          return Array.from(context.getImageData(16, 16, 1, 1).data);
        })()`, returnByValue: true, awaitPromise: true }, sessionId);
      assert.deepEqual(result.value, [19, 135, 71, 255], 'the frozen page uses the site’s original icon');
      await controller.unfreezeTabById(parent.id);
      await waitFor(() => parent.url === `${base}/next`, 'return from frozen snapshot');
    }
    await controller.closeTab(child.id);
    await controller.closeTab(separateWindowTab.id);
    await waitFor(() => child.closedAt, 'closed-tab timestamp');
    assert.ok(child.closedAt >= child.openedAt);
    await assert.rejects(controller.focusTab(child.id), /no longer open/);
    await controller.stop();
    assert.ok(controller.session.endedAt);
    assert.ok(controller.session.tabs.every((tab) => tab.closedAt));
    assert.equal(controller.listSessions().length, 1);
    const saved = controller.loadSession(controller.session.id);
    assert.equal(saved.tabs.find((tab) => tab.id === child.id).openerId, parent.id);
    assert.ok(saved.tabs.find((tab) => tab.id === child.id).thumbnail);
    console.log('PASS: browser launch without automation mode, discovery, opener arrows, JPEG capture, navigation, focus, closure, and session persistence.');
  } finally {
    await attached.stop();
    await controller.stop();
    clearTimeout(controller.persistTimer);
    await new Promise((resolve) => server.close(resolve));
    // Chromium may hold profile locks briefly after Browser.close.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch { console.log(`Temporary browser profile remains at ${dataDir}`); }
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
