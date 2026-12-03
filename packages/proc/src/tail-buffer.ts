/** Keeps the last `limit` bytes written to it: the end of a log is where the error is. */
export class TailBuffer {
  private chunks: Buffer[] = []
  private size = 0
  private dropped = false

  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.size += chunk.length
    while (this.size > this.limit && this.chunks.length > 0) {
      const first = this.chunks[0] as Buffer
      const excess = this.size - this.limit
      this.dropped = true
      if (first.length <= excess) {
        this.chunks.shift()
        this.size -= first.length
      } else {
        this.chunks[0] = first.subarray(excess)
        this.size -= excess
      }
    }
  }

  get truncated(): boolean {
    return this.dropped
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}
