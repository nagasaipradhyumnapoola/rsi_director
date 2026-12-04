/** What replaces a secret. */
export const REDACTED = '[redacted]'

/** Shapes of credentials common enough to look for in any text that leaves the profile. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g
]

/** `Bearer <token>` and `password=...`-style assignments keep their label, lose their value. */
const LABELLED: readonly RegExp[] = [
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)["']?\s*[=:]\s*["']?)[^\s"',;]+/gi
]

/** Field names whose values are always secret, compared without case, dashes or underscores. */
const BUILT_IN_FIELDS = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'privatekey',
  'clientsecret',
  'personsecret'
]

const fieldKey = (name: string): string => name.toLowerCase().replace(/[-_.\s]/g, '')

export function redactText(text: string): string {
  let out = text
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, REDACTED)
  }
  for (const pattern of LABELLED) {
    out = out.replace(pattern, (_match, label: string) => `${label}${REDACTED}`)
  }
  return out
}

/**
 * A copy of `value` with secrets removed: whole values under sensitive field names, and secret
 * shapes inside any text. `extraFields` are a project's own sensitive names.
 */
export function redactValue(value: unknown, extraFields: readonly string[] = []): unknown {
  const fields = new Set([...BUILT_IN_FIELDS, ...extraFields.map(fieldKey)])
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') {
      return redactText(item)
    }
    if (Array.isArray(item)) {
      return item.map(visit)
    }
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item).map(([key, inner]) => [
          key,
          fields.has(fieldKey(key)) && inner !== null && inner !== '' ? REDACTED : visit(inner)
        ])
      )
    }
    return item
  }
  return visit(value)
}
