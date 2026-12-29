const path = require('node:path');
const { Worker } = require('node:worker_threads');

class IoWorkerClient {
  constructor(workerPath = path.join(__dirname, 'io-worker.cjs')) {
    this.workerPath = workerPath;
    this.worker = null;
    this.nextId = 1;
    this.pending = new Map();
    this.disposed = false;
  }

  ensureWorker() {
    if (this.disposed) throw new Error('I/O worker has been disposed.');
    if (this.worker) return this.worker;
    const worker = new Worker(this.workerPath);
    worker.unref();
    worker.on('message', ({ id, ok, result, error }) => {
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (ok) entry.resolve(result);
      else {
        const err = new Error(error?.message || 'Worker task failed.');
        if (error?.code) err.code = error.code;
        entry.reject(err);
      }
    });
    worker.on('error', (error) => {
      if (this.worker === worker) this.worker = null;
      this.rejectAll(error);
    });
    worker.on('exit', (code) => {
      if (this.worker === worker) this.worker = null;
      if (this.pending.size) this.rejectAll(new Error(`I/O worker exited unexpectedly (code ${code}).`));
    });
    this.worker = worker;
    return worker;
  }

  rejectAll(error) {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }

  run(task, payload) {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, task, payload });
    });
  }

  copyBrowserDataDir(source, destination) {
    return this.run('copyBrowserDataDir', { source, destination });
  }

  deleteSession(dataDir, id) {
    return this.run('deleteSession', { dataDir, id });
  }

  persistSession(dataDir, session, lastPersistedSession) {
    return this.run('persistSession', { dataDir, session, lastPersistedSession });
  }

  listSessions(dataDir) {
    return this.run('listSessions', { dataDir });
  }

  loadSession(dataDir, id, activeSessionId = null) {
    return this.run('loadSession', { dataDir, id, activeSessionId });
  }

  reorderSession(dataDir, sessionId, targetSessionId, before) {
    return this.run('reorderSession', { dataDir, sessionId, targetSessionId, before });
  }

  exportSession(filePath, session) {
    return this.run('exportSession', { filePath, session });
  }

  async dispose() {
    this.disposed = true;
    const worker = this.worker;
    this.worker = null;
    this.rejectAll(new Error('I/O worker disposed.'));
    if (worker) await worker.terminate().catch(() => {});
  }
}

module.exports = { IoWorkerClient };
