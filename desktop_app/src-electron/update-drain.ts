export class UpdateDrain {
  private resume?: () => void;
  private gate?: Promise<void>;
  private readonly operations = new Map<symbol, string>();

  get paused() { return !!this.gate; }

  begin() {
    this.gate ??= new Promise<void>(resolve => { this.resume = resolve; });
  }

  cancel() {
    this.gate = undefined;
    this.resume?.();
    this.resume = undefined;
  }

  async waitForDispatch() {
    while (this.gate) await this.gate;
  }

  assertOpen() {
    if (this.paused) throw new Error('更新正在等待任务收尾，请在更新后重试，或选择稍后安装');
  }

  async track<T>(label: string, operation: () => T | Promise<T>): Promise<T> {
    const token = Symbol();
    this.operations.set(token, label);
    try { return await operation(); }
    finally { this.operations.delete(token); }
  }

  get labels() { return [...new Set(this.operations.values())]; }
}
