import { PROTOCOL_ERRORS, ProtocolError, isRecord } from './frames.js'

const invalid = (message: string) => new ProtocolError('invalid_argument', message)

/** Reads a request's params, refusing anything of the wrong shape with a message that names it. */
export class Params {
  private readonly value: Record<string, unknown>

  constructor(value: unknown, method: string) {
    if (value === undefined || value === null) {
      this.value = {}
    } else if (isRecord(value)) {
      this.value = value
    } else {
      throw new ProtocolError(PROTOCOL_ERRORS.badFrame, `${method} takes an object of params.`)
    }
  }

  has(key: string): boolean {
    return this.value[key] !== undefined && this.value[key] !== null
  }

  str(key: string, max = 4_000): string {
    const value = this.value[key]
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
      throw invalid(`${key} must be non-empty text of at most ${max} characters.`)
    }
    return value
  }

  optStr(key: string, max = 4_000): string | undefined {
    return this.has(key) ? this.str(key, max) : undefined
  }

  int(key: string, min: number, max: number): number {
    const value = this.value[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw invalid(`${key} must be a whole number from ${min} to ${max}.`)
    }
    return value
  }

  optInt(key: string, min: number, max: number): number | undefined {
    return this.has(key) ? this.int(key, min, max) : undefined
  }

  bool(key: string): boolean {
    const value = this.value[key]
    if (typeof value !== 'boolean') {
      throw invalid(`${key} must be true or false.`)
    }
    return value
  }

  oneOf<T extends string>(key: string, choices: readonly T[]): T {
    const value = this.value[key]
    if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) {
      throw invalid(`${key} must be one of ${choices.join(', ')}.`)
    }
    return value as T
  }

  optRecord(key: string): Record<string, unknown> | undefined {
    if (!this.has(key)) {
      return undefined
    }
    const value = this.value[key]
    if (!isRecord(value)) {
      throw invalid(`${key} must be an object.`)
    }
    return value
  }

  optList(key: string, maxItems: number): unknown[] | undefined {
    if (!this.has(key)) {
      return undefined
    }
    const value = this.value[key]
    if (!Array.isArray(value) || value.length > maxItems) {
      throw invalid(`${key} must be a list of at most ${maxItems} items.`)
    }
    return value
  }

  optStrList(key: string, maxItems: number, maxLength = 1_000): string[] | undefined {
    const list = this.optList(key, maxItems)
    if (list?.some((item) => typeof item !== 'string' || item.length > maxLength)) {
      throw invalid(`${key} must list text of at most ${maxLength} characters each.`)
    }
    return list as string[] | undefined
  }
}
