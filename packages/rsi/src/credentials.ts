import { runProcess, windowsSystemBinary } from '@director/proc'

/**
 * Where the reasoner's API keys live: the operating system's own credential store. A key is handed
 * to the store's tool on stdin, never as an argument other processes could read, and only the
 * service reads it back, when it calls the reasoner. No request returns a key.
 */
export type CredentialStore = {
  set(account: string, secret: string): Promise<void>
  get(account: string): Promise<string | null>
  remove(account: string): Promise<void>
}

const SERVICE = 'Director'
const ACCOUNT = /^[a-z][a-z0-9.:-]{0,99}$/
/** Printable, no spaces or quotes: every provider's keys fit, and no store tool can misparse it. */
const SECRET = /^[A-Za-z0-9._~+/=:-]{8,1024}$/

export function checkAccount(account: string): string {
  if (!ACCOUNT.test(account)) {
    throw new Error(`${account} cannot name a credential.`)
  }
  return account
}

export function checkSecret(secret: string): string {
  if (!SECRET.test(secret)) {
    throw new Error(
      'A key is 8 to 1024 characters of letters, digits and . _ ~ + / = : - with no spaces.'
    )
  }
  return secret
}

export type StoreCall = { program: string; args: string[]; input?: string }

/** PowerShell's -EncodedCommand takes UTF-16LE in base64; the script carries no secret. */
const encoded = (script: string) => Buffer.from(script, 'utf16le').toString('base64')

const WINDOWS_PRELUDE = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DirectorCredentials {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Credential {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int BlobSize; public IntPtr Blob; public int Persist; public int AttributeCount;
    public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref Credential credential, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr buffer);
  public static void Write(string target, string secret) {
    byte[] bytes = Encoding.UTF8.GetBytes(secret);
    Credential c = new Credential();
    c.Type = 1; c.TargetName = target; c.UserName = "director"; c.Persist = 2;
    c.BlobSize = bytes.Length; c.Blob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, c.Blob, bytes.Length);
      if (!CredWriteW(ref c, 0)) { throw new System.ComponentModel.Win32Exception(); }
    } finally { Marshal.FreeHGlobal(c.Blob); }
  }
  public static string Read(string target) {
    IntPtr found;
    if (!CredReadW(target, 1, 0, out found)) { return null; }
    try {
      Credential c = (Credential)Marshal.PtrToStructure(found, typeof(Credential));
      byte[] bytes = new byte[c.BlobSize];
      Marshal.Copy(c.Blob, bytes, 0, c.BlobSize);
      return Encoding.UTF8.GetString(bytes);
    } finally { CredFree(found); }
  }
  public static void Delete(string target) { CredDeleteW(target, 1, 0); }
}
'@
`

/** The store tool to run for each operation on this platform. Exported so tests can see argv. */
export function storeCall(
  platform: NodeJS.Platform,
  operation: 'set' | 'get' | 'remove',
  account: string,
  secret = '',
  env: NodeJS.ProcessEnv = process.env
): StoreCall {
  const name = checkAccount(account)
  if (platform === 'win32') {
    const target = `${SERVICE}/${name}`
    const body = {
      set: `[DirectorCredentials]::Write('${target}', [Console]::In.ReadLine())`,
      get: `$s = [DirectorCredentials]::Read('${target}'); if ($s -ne $null) { [Console]::Out.Write($s) }`,
      remove: `[DirectorCredentials]::Delete('${target}')`
    }[operation]
    return {
      program: windowsSystemBinary('WindowsPowerShell\\v1.0\\powershell.exe', env),
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(WINDOWS_PRELUDE + body)],
      ...(operation === 'set' ? { input: `${secret}\n` } : {})
    }
  }
  if (platform === 'darwin') {
    if (operation === 'set') {
      // `security -i` reads commands from stdin, so the key never appears in an argument list.
      return {
        program: '/usr/bin/security',
        args: ['-i'],
        input: `add-generic-password -U -s ${SERVICE} -a ${name} -w ${secret}\n`
      }
    }
    const verb = operation === 'get' ? 'find-generic-password' : 'delete-generic-password'
    return {
      program: '/usr/bin/security',
      args: [verb, '-s', SERVICE, '-a', name, ...(operation === 'get' ? ['-w'] : [])]
    }
  }
  const attributes = ['application', 'director', 'account', name]
  if (operation === 'set') {
    return {
      program: 'secret-tool',
      args: ['store', `--label=${SERVICE} ${name}`, ...attributes],
      input: secret
    }
  }
  return { program: 'secret-tool', args: [operation === 'get' ? 'lookup' : 'clear', ...attributes] }
}

/** The platform's credential store, driven by its own tool. */
export function osCredentialStore(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): CredentialStore {
  const run = async (call: StoreCall) =>
    runProcess({ ...call, env, timeoutMs: 60_000, maxOutputBytes: 16 * 1024 })
  return {
    async set(account, secret) {
      const result = await run(storeCall(platform, 'set', account, checkSecret(secret), env))
      if (result.code !== 0) {
        throw new Error(
          `The credential store refused the key: ${result.stderr.trim().slice(0, 300)}`
        )
      }
    },
    async get(account) {
      const result = await run(storeCall(platform, 'get', account, '', env))
      const value = result.stdout.trim()
      return result.code === 0 && value ? value : null
    },
    async remove(account) {
      await run(storeCall(platform, 'remove', account, '', env))
    }
  }
}

/** Keeps keys in memory, for tests and for a service started without a credential store. */
export class MemoryCredentialStore implements CredentialStore {
  private readonly keys = new Map<string, string>()

  async set(account: string, secret: string): Promise<void> {
    this.keys.set(checkAccount(account), checkSecret(secret))
  }

  async get(account: string): Promise<string | null> {
    return this.keys.get(checkAccount(account)) ?? null
  }

  async remove(account: string): Promise<void> {
    this.keys.delete(checkAccount(account))
  }
}
