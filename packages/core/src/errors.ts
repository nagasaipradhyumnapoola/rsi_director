export const ERROR_CODES = [
  'invalid_argument',
  'not_found',
  'invalid_transition',
  'conflict',
  'budget_exhausted',
  'approval_required'
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

/** An error Director expects and explains. Its message says what to do next. */
export class DirectorError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'DirectorError'
  }
}

export function invalid(message: string): DirectorError {
  return new DirectorError('invalid_argument', message)
}

export function notFound(message: string): DirectorError {
  return new DirectorError('not_found', message)
}
