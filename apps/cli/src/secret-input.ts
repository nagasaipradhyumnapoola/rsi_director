/**
 * Reads one line the user types without showing it, or the first line of piped input. Used for
 * the terminal approval code, which must never travel on the command line: other processes can
 * read a program's arguments.
 */
export function readSecretLine(
  prompt: string,
  input: NodeJS.ReadStream = process.stdin,
  output: NodeJS.WritableStream = process.stderr
): Promise<string> {
  return input.isTTY ? fromKeyboard(prompt, input, output) : fromPipe(input)
}

function fromKeyboard(
  prompt: string,
  input: NodeJS.ReadStream,
  output: NodeJS.WritableStream
): Promise<string> {
  output.write(prompt)
  return new Promise((resolve, reject) => {
    let typed = ''
    const done = (error: Error | null) => {
      input.off('data', onData)
      input.setRawMode(false)
      input.pause()
      output.write('\n')
      if (error) {
        reject(error)
      } else {
        resolve(typed)
      }
    }
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\r' || char === '\n') {
          done(null)
          return
        }
        if (char === '\u0003' || char === '\u0004') {
          done(new Error('No code was entered.'))
          return
        }
        typed = char === '\u007f' || char === '\b' ? typed.slice(0, -1) : typed + char
      }
    }
    input.setRawMode(true)
    input.resume()
    input.on('data', onData)
  })
}

async function fromPipe(input: NodeJS.ReadStream): Promise<string> {
  let text = ''
  for await (const chunk of input) {
    text += String(chunk)
    const end = text.search(/\r?\n/)
    if (end !== -1) {
      return text.slice(0, end)
    }
    if (text.length > 256) {
      break
    }
  }
  return text.slice(0, 256)
}
