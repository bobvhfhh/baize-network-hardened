export class ZoneSettingsMutationQueue {
  constructor() {
    this.locks = new Map();
  }

  async run(zoneId, operation) {
    const key = String(zoneId).toLowerCase();
    const previous = this.locks.get(key);
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.locks.set(key, current);

    if (previous) await previous;

    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(key) === current) this.locks.delete(key);
    }
  }
}
