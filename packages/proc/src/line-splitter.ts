import { StringDecoder } from 'node:string_decoder'

/** Longest line kept; past it the rest of the line is dropped, so one line cannot fill memory. */
const MAX_LINE = 4 * 1024 * 1024

/** Turns a byte stream into lines, keeping multi-byte characters whole across chunks. */
export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8')
  private pending = ''
  private overflowing = false

  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: Buffer): void {
    const parts = (this.pending + this.decoder.write(chunk)).split('\n')
    this.pending = parts.pop() ?? ''
    for (const part of parts) {
      this.emit(part)
      this.overflowing = false
    }
    if (this.pending.length > MAX_LINE) {
      this.pending = ''
      this.overflowing = true
    }
  }

  end(): void {
    const rest = this.pending + this.decoder.end()
    this.pending = ''
    if (rest) {
      this.emit(rest)
    }
  }

  private emit(part: string): void {
    if (!this.overflowing) {
      this.onLine(part.endsWith('\r') ? part.slice(0, -1) : part)
    }
  }
}
