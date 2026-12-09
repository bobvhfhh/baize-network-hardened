export class ZoneRuleMutationQueue {
  constructor() {
    this.operations = new Map();
  }

  run(key, operation) {
    return this.enqueue(key, "exclusive", operation);
  }

  runConcurrent(key, operation) {
    // Automation keeps its per-rule lock; a waiting manual write holds back later toggles.
    return this.enqueue(key, "shared", operation);
  }

  enqueue(key, mode, operation) {
    const normalizedKey = String(key).toLowerCase();
    let state = this.operations.get(normalizedKey);
    if (!state) {
      state = { activeConcurrent: 0, queue: [], exclusiveActive: false };
      this.operations.set(normalizedKey, state);
    }

    return new Promise((resolve, reject) => {
      state.queue.push({ mode, operation, reject, resolve });
      this.pump(normalizedKey, state);
    });
  }

  pump(key, state) {
    if (state.exclusiveActive) return;
    const next = state.queue[0];
    if (!next) {
      if (state.activeConcurrent === 0) this.operations.delete(key);
      return;
    }

    if (next.mode === "exclusive") {
      if (state.activeConcurrent > 0) return;
      state.queue.shift();
      state.exclusiveActive = true;
      this.execute(next, () => {
        state.exclusiveActive = false;
        this.pump(key, state);
      });
      return;
    }

    while (state.queue[0]?.mode === "shared") {
      const entry = state.queue.shift();
      state.activeConcurrent += 1;
      this.execute(entry, () => {
        state.activeConcurrent -= 1;
        this.pump(key, state);
      });
    }
  }

  execute(entry, release) {
    Promise.resolve()
      .then(entry.operation)
      .then(
        (value) => { release(); entry.resolve(value); },
        (error) => { release(); entry.reject(error); }
      );
  }
}
