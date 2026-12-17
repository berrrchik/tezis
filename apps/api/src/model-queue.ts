import { observeQueueWait, recordQueueRejected, setQueueStats } from "./metrics.js";

export type QueueRejectReason = "queue_full" | "queue_timeout";

export class QueueRejectedError extends Error {
  readonly reason: QueueRejectReason;

  constructor(reason: QueueRejectReason) {
    super(reason === "queue_full" ? "Очередь запросов к модели заполнена." : "Истекло время ожидания в очереди к модели.");
    this.name = "QueueRejectedError";
    this.reason = reason;
  }
}

type Waiter = {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  enqueuedAt: number;
};

export class ModelQueue {
  active = 0;
  waiters: Waiter[] = [];

  constructor(
    public readonly maxConcurrent: number,
    public readonly maxQueue: number,
    public readonly timeoutMs: number,
  ) {}

  private updateMetrics(): void {
    setQueueStats(this.active, this.waiters.length);
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  acquire(): Promise<() => void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      this.updateMetrics();
      return Promise.resolve(this.makeRelease());
    }
    if (this.waiters.length >= this.maxQueue) {
      recordQueueRejected("queue_full");
      this.updateMetrics();
      return Promise.reject(new QueueRejectedError("queue_full"));
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        enqueuedAt: Date.now(),
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          recordQueueRejected("queue_timeout");
          this.updateMetrics();
          reject(new QueueRejectedError("queue_timeout"));
        }, this.timeoutMs),
      };
      this.waiters.push(waiter);
      this.updateMetrics();
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      clearTimeout(next.timer);
      observeQueueWait((Date.now() - next.enqueuedAt) / 1000);
      next.resolve(this.makeRelease());
      return;
    }
    this.active = Math.max(0, this.active - 1);
    this.updateMetrics();
  }
}

export const modelQueue = new ModelQueue(
  Math.max(1, Number(process.env.MODEL_MAX_CONCURRENT || 2)),
  Math.max(0, Number(process.env.MODEL_MAX_QUEUE || 2)),
  Math.max(1, Number(process.env.MODEL_QUEUE_TIMEOUT_MS || 15_000)),
);
