export class QueueFullError extends Error { constructor() { super('External request queue is full.'); } }
export class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly limit: number, private readonly maxQueued: number) {}
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      if (this.queue.length >= this.maxQueued) throw new QueueFullError();
      await new Promise<void>(resolve => this.queue.push(resolve));
    }
    this.active++;
    try { return await task(); }
    finally { this.active--; this.queue.shift()?.(); }
  }
  get activeCount(): number { return this.active; }
  get queuedCount(): number { return this.queue.length; }
}
export const externalSlots = new Semaphore(4, 24);
export const tileSlots = new Semaphore(2, 12);
const nominatimSlots = new Semaphore(1, 8);
let nextNominatimStart = 0;
export async function nominatimRequest(url: string): Promise<Response> {
  return nominatimSlots.run(() => externalSlots.run(async () => {
    const wait = Math.max(0, nextNominatimStart - Date.now());
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    nextNominatimStart = Date.now() + 1100;
    return fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mann/1.0 (navigation simulator)' }, signal: AbortSignal.timeout(8000) });
  }));
}
