/** Minimal FIFO async mutex. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  private _locked = 0;
  get pending(): number {
    return this._locked;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const prev = this.tail;
    this.tail = prev.then(() => next);
    this._locked++;
    await prev;
    try {
      return await fn();
    } finally {
      this._locked--;
      release();
    }
  }
}

/** Keyed mutexes (e.g. per wallet). */
export class KeyedMutex {
  private map = new Map<string, Mutex>();
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let m = this.map.get(key);
    if (!m) {
      m = new Mutex();
      this.map.set(key, m);
    }
    const mm = m;
    return mm.run(fn).finally(() => {
      if (mm.pending === 0) this.map.delete(key);
    });
  }
}
