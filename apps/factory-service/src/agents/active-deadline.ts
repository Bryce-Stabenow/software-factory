// Human approval time does not consume the builder's active execution budget.
export class ActiveDeadline {
  private controller = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private started = performance.now();
  constructor(private remaining: number) { this.resume(); }
  get signal() { return this.controller.signal; }
  pause() {
    if (!this.timer) return;
    clearTimeout(this.timer); this.timer = undefined;
    this.remaining -= performance.now() - this.started;
  }
  resume() {
    if (this.timer || this.signal.aborted) return;
    this.started = performance.now();
    this.timer = setTimeout(() => this.controller.abort(new DOMException('Implementation exceeded its time limit.', 'TimeoutError')), Math.max(0, this.remaining));
    this.timer.unref();
  }
  dispose() { if (this.timer) clearTimeout(this.timer); this.timer = undefined; }
}
