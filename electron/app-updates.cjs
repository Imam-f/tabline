const checkInterval = 4 * 60 * 60 * 1000;

function startAppUpdates(updater, onChange) {
  let status = 'idle';
  let version = null;
  let pending = null;
  let disposed = false;

  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;

  function setStatus(next) {
    status = next;
    if (!disposed) onChange();
  }

  updater.on('update-available', () => setStatus('downloading'));
  updater.on('update-downloaded', (info) => {
    version = info.version;
    setStatus('ready');
  });
  updater.on('error', (error) => {
    console.error('Tabline update:', error.message);
    if (status === 'installing') {
      version = null;
      setStatus('idle');
    }
  });

  function check() {
    if (disposed || version) return Promise.resolve({ status, version });
    if (pending) return pending;
    pending = Promise.resolve().then(async () => {
      try {
        const result = await updater.checkForUpdates();
        await result?.downloadPromise;
        return { status: version ? 'ready' : 'current', version };
      } catch {
        return { status: 'error' };
      } finally {
        pending = null;
        if (!version) setStatus('idle');
      }
    });
    setStatus('checking');
    return pending;
  }

  const initialCheck = setTimeout(() => void check(), 5000);
  const regularCheck = setInterval(() => void check(), checkInterval);
  initialCheck.unref();
  regularCheck.unref();

  return {
    get status() { return status; },
    get version() { return version; },
    check,
    restart() {
      if (disposed || status !== 'ready') return;
      setStatus('installing');
      updater.quitAndInstall(true, true);
    },
    deferInstall() { updater.autoInstallOnAppQuit = false; },
    dispose() {
      disposed = true;
      clearTimeout(initialCheck);
      clearInterval(regularCheck);
    },
  };
}

module.exports = { startAppUpdates };
