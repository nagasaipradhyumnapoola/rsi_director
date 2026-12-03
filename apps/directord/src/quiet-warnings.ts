/**
 * Node marks its built-in SQLite experimental and says so on first use. Director depends on it on
 * purpose, and the notice reads like a fault in a command's output, so only that notice is
 * dropped. Every other warning still prints.
 */
const emit = process.emitWarning.bind(process)

process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message
  const type = typeof rest[0] === 'string' ? rest[0] : (rest[0] as { type?: string })?.type
  if (type === 'ExperimentalWarning' && text.includes('SQLite')) {
    return
  }
  // oxlint-disable-next-line typescript/no-explicit-any -- forwarding Node's overloaded signature unchanged
  return (emit as (...args: any[]) => void)(warning, ...rest)
}) as typeof process.emitWarning
