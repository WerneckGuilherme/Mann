export class BoundedCache<T> {
  private readonly entries = new Map<string, { value: T; expires: number; bytes: number }>();
  private bytes = 0;
  constructor(private readonly maxEntries: number, private readonly maxBytes: number, private readonly ttlMs: number) {}
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) { this.delete(key); return undefined; }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: string, value: T): void {
    const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
    this.delete(key);
    if (bytes > this.maxBytes) return;
    this.entries.set(key, { value, expires: Date.now() + this.ttlMs, bytes });
    this.bytes += bytes;
    for (const [name, entry] of this.entries) if (entry.expires <= Date.now()) this.delete(name);
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) this.delete(this.entries.keys().next().value!);
  }
  delete(key: string): void {
    const entry = this.entries.get(key);
    if (entry) { this.bytes -= entry.bytes; this.entries.delete(key); }
  }
  get size(): number { return this.entries.size; }
  get byteSize(): number { return this.bytes; }
}
