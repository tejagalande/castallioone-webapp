#!/usr/bin/env node
/**
 * Resilient Hostinger FTP / FTPS / SFTP Deployment Script for Castallio One
 *
 * Powered by native `lftp` (C binary on Ubuntu GitHub Actions runners) with a Node.js
 * TCP preflight probe to permanently eliminate:
 *   1. `FTPError: 550 /jobs/<state>/<city>/<role>: No such file or directory`
 *      (uses scoped `lftp mirror --reverse --delete` on assets/, jobs/, blog/ only)
 *   2. `Error: Timeout (control socket)` in basic-ftp (enforces IPv4, classic PASV without EPSV,
 *      automatic control-socket reconnect/keepalive, TLS fallback, and Hostinger SFTP port 65002 fallback)
 *   3. Untracked Hostinger root file deletion (root files & .well-known/acme-challenge are never pruned)
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import dns from 'node:dns'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

dns.setDefaultResultOrder('ipv4first')

const LEGACY_STATE_FILES = [
  '.ftp-deploy-sync-state.json',
  '.ftp-deploy-sync-state-v2.json',
  '.castallio-deploy-manifest.json',
]
/** Subdirectories fully owned by the Vite + SEO build where stale files/folders should be pruned. */
export const MANAGED_CLEANUP_DIRS = ['assets', 'jobs', 'blog']
const HOSTINGER_SFTP_PORT = 65002

/**
 * Escapes a string safely for double-quoted literals inside an lftp script file.
 * Note: lftp script files (`lftp -f`) do NOT perform shell `$VAR` expansion; only `\` and `"` are special.
 */
export function escapeLftpQuoted(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
}

/**
 * Parses FTP_SERVER and optional FTP_PROTOCOL / FTP_PORT into host, port, and protocol ('ftp' | 'ftps' | 'sftp').
 */
export function parseFtpServer(rawServer, rawProtocol = '', rawPort = '') {
  const trimmed = String(rawServer || '').trim()
  if (!trimmed) {
    throw new Error('Missing required environment variable: FTP_SERVER')
  }

  let protocol = String(rawProtocol || '').trim().toLowerCase()
  let withoutProto = trimmed

  if (/^sftp:\/\//i.test(withoutProto)) {
    if (!protocol) protocol = 'sftp'
    withoutProto = withoutProto.replace(/^sftp:\/\//i, '')
  } else if (/^ftps:\/\//i.test(withoutProto)) {
    if (!protocol) protocol = 'ftps'
    withoutProto = withoutProto.replace(/^ftps:\/\//i, '')
  } else if (/^ftp:\/\//i.test(withoutProto)) {
    if (!protocol) protocol = 'ftp'
    withoutProto = withoutProto.replace(/^ftp:\/\//i, '')
  }

  // Strip any trailing path segments accidentally included in FTP_SERVER
  const hostPortPart = withoutProto.split('/')[0].trim()
  let host = hostPortPart
  let explicitPort = Number.parseInt(String(rawPort || '').trim(), 10)

  const colonIdx = hostPortPart.lastIndexOf(':')
  if (colonIdx > 0) {
    const parsedFromHost = Number.parseInt(hostPortPart.slice(colonIdx + 1), 10)
    if (!Number.isNaN(parsedFromHost) && parsedFromHost > 0) {
      host = hostPortPart.slice(0, colonIdx)
      if (Number.isNaN(explicitPort) || explicitPort <= 0) {
        explicitPort = parsedFromHost
      }
    }
  }

  // Auto-detect Hostinger SFTP when port 65002 or 22 is configured
  if (!protocol) {
    if (explicitPort === HOSTINGER_SFTP_PORT || explicitPort === 22) {
      protocol = 'sftp'
    } else {
      protocol = 'ftp'
    }
  }

  const port =
    !Number.isNaN(explicitPort) && explicitPort > 0
      ? explicitPort
      : protocol === 'sftp'
      ? HOSTINGER_SFTP_PORT
      : protocol === 'ftps-legacy'
      ? 990
      : 21

  return { host, port, protocol }
}

/**
 * Joins POSIX remote paths cleanly without double slashes.
 */
export function normalizeRemoteServerDir(rawDir) {
  const trimmed = String(rawDir || '').trim().replace(/\\/g, '/')
  if (!trimmed || trimmed === '.' || trimmed === './') {
    return ''
  }
  return trimmed.replace(/\/+$/, '')
}

/**
 * Generates a deterministic lftp batch script that:
 *   1. Configures IPv4, classic PASV (no EPSV), keepalive retries, and hidden-file listing
 *   2. Uploads root files, .htaccess, and .well-known/assetlinks.json WITHOUT deleting Hostinger files
 *   3. Mirrors assets/, jobs/, and blog/ WITH `--delete` so expired job directories are pruned cleanly
 */
export function generateLftpScript({
  host,
  port,
  protocol,
  sslMode = 'plain', // 'plain' | 'tls-optional' | 'tls-required' | 'sftp'
  user,
  password,
  remoteDir = '',
  localDir,
  existingLocalManagedDirs = MANAGED_CLEANUP_DIRS,
  hasHtaccess = true,
  hasAssetlinks = true,
}) {
  const lines = [
    'set cmd:fail-exit yes',
    'set net:timeout 25',
    'set net:max-retries 3',
    'set net:reconnect-interval-base 3',
    'set net:reconnect-interval-multiplier 1',
    'set dns:order "inet"',
  ]

  let targetUrl
  if (protocol === 'sftp' || sslMode === 'sftp') {
    lines.push('set sftp:auto-confirm yes')
    lines.push('set sftp:connect-program "ssh -a -x -o StrictHostKeyChecking=no -o ConnectTimeout=20"')
    targetUrl = `sftp://${host}:${port}`
  } else {
    lines.push('set ftp:passive-mode yes')
    lines.push('set ftp:prefer-epsv no')
    lines.push('set ftp:list-options -a')
    lines.push('set ftp:use-feat yes')

    if (sslMode === 'plain') {
      lines.push('set ftp:ssl-allow no')
    } else if (sslMode === 'tls-required') {
      lines.push('set ftp:ssl-allow yes')
      lines.push('set ftp:ssl-force yes')
      lines.push('set ftp:ssl-protect-data yes')
      lines.push('set ssl:verify-certificate no')
      lines.push('set ssl:check-hostname no')
    } else {
      // tls-optional: allow control-channel TLS if offered, keep data channel firewall-friendly
      lines.push('set ftp:ssl-allow yes')
      lines.push('set ftp:ssl-force no')
      lines.push('set ftp:ssl-protect-data no')
      lines.push('set ssl:verify-certificate no')
      lines.push('set ssl:check-hostname no')
    }

    const scheme = protocol === 'ftps-legacy' ? 'ftps' : 'ftp'
    targetUrl = `${scheme}://${host}:${port}`
  }

  lines.push(
    `open -u "${escapeLftpQuoted(user)}","${escapeLftpQuoted(password)}" "${escapeLftpQuoted(targetUrl)}"`
  )

  const cleanRemoteDir = normalizeRemoteServerDir(remoteDir)
  const isSftpMode = protocol === 'sftp' || sslMode === 'sftp'
  if (cleanRemoteDir && cleanRemoteDir !== '/') {
    lines.push('set cmd:fail-exit no')
    lines.push(`mkdir -pf "${escapeLftpQuoted(cleanRemoteDir)}"`)
    lines.push('set cmd:fail-exit yes')
    lines.push(`cd "${escapeLftpQuoted(cleanRemoteDir)}"`)
  } else if (cleanRemoteDir === '/') {
    lines.push('cd /')
  } else if (isSftpMode) {
    // On Hostinger SFTP (port 65002), home dir is /home/uXXXX; enter the domain's public_html automatically
    lines.push('set cmd:fail-exit no')
    lines.push('cd "domains/castallioone.com/public_html" || cd "public_html"')
    lines.push('set cmd:fail-exit yes')
  }
  lines.push('pwd')

  // Silently clean legacy sync state files if present
  lines.push('set cmd:fail-exit no')
  for (const legacy of LEGACY_STATE_FILES) {
    lines.push(`rm -f "${escapeLftpQuoted(legacy)}"`)
  }
  lines.push('set cmd:fail-exit yes')

  const posixLocalRoot = localDir.replace(/\\/g, '/').replace(/\/+$/, '')
  const hasAssetsDir = existingLocalManagedDirs.includes('assets')
  const contentDirs = existingLocalManagedDirs.filter((d) => d !== 'assets')

  // Step 1: Upload new hashed bundles to assets/ FIRST (without --delete yet)
  // so new JS/CSS files exist on the server before index.html points to them.
  if (hasAssetsDir) {
    lines.push('set cmd:fail-exit no')
    lines.push('mkdir -pf "assets"')
    lines.push('set cmd:fail-exit yes')
    lines.push(
      `mirror --reverse --transfer-all --verbose --parallel=3` +
        ` "${escapeLftpQuoted(`${posixLocalRoot}/assets`)}/" "assets"`
    )
  }

  // Step 2: Upload all root static files with --transfer-all (CRITICAL: never use --ignore-time alone,
  // because Vite's 8-char bundle hash keeps index.html the exact same byte size across builds!).
  lines.push(
    `mirror --reverse --transfer-all --verbose --parallel=3` +
      ` --exclude "^assets/" --exclude "^jobs/" --exclude "^blog/"` +
      ` "${escapeLftpQuoted(posixLocalRoot)}/" .`
  )

  // Explicitly overwrite index.html, .htaccess, and .well-known/assetlinks.json
  lines.push(`put -O . "${escapeLftpQuoted(`${posixLocalRoot}/index.html`)}"`)
  if (hasHtaccess) {
    lines.push(`put -O . "${escapeLftpQuoted(`${posixLocalRoot}/.htaccess`)}"`)
  }
  if (hasAssetlinks) {
    lines.push('set cmd:fail-exit no')
    lines.push('mkdir -pf ".well-known"')
    lines.push('set cmd:fail-exit yes')
    lines.push(
      `put -O .well-known "${escapeLftpQuoted(`${posixLocalRoot}/.well-known/assetlinks.json`)}"`
    )
  }

  // Step 3: Mirror SEO content directories (jobs/, blog/) with --transfer-all --delete
  for (const subdir of contentDirs) {
    lines.push('set cmd:fail-exit no')
    lines.push(`mkdir -pf "${escapeLftpQuoted(subdir)}"`)
    lines.push('set cmd:fail-exit yes')
    lines.push(
      `mirror --reverse --transfer-all --delete --verbose --parallel=3` +
        ` "${escapeLftpQuoted(`${posixLocalRoot}/${subdir}`)}/" "${escapeLftpQuoted(subdir)}"`
    )
  }

  // Step 4: Prune obsolete old-hash JS/CSS files from assets/ now that fresh index.html is live
  if (hasAssetsDir) {
    lines.push(
      `mirror --reverse --delete --ignore-time --verbose --parallel=3` +
        ` "${escapeLftpQuoted(`${posixLocalRoot}/assets`)}/" "assets"`
    )
  }

  lines.push('bye')
  return lines.join('\n') + '\n'
}

/**
 * Resolves a hostname to its IPv4 A-record address.
 */
async function resolveIpv4(hostname) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    return hostname
  }
  try {
    const res = await dns.promises.lookup(hostname, { family: 4 })
    if (res?.address) return res.address
  } catch (err) {
    console.warn(`[deploy] IPv4 lookup note for ${hostname}: ${err.message}`)
  }
  return hostname
}

/**
 * Performs a fast TCP + greeting banner probe against host:port so network/firewall blocks
 * are diagnosed immediately instead of hanging silently for minutes.
 */
function probeTcpBanner(host, port, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    let tcpConnected = false
    let banner = ''
    let settled = false

    const socket = net.createConnection({ host, port, family: 4 })
    socket.setTimeout(timeoutMs)

    const finish = (result) => {
      if (settled) return
      settled = true
      try {
        socket.destroy()
      } catch {
        // ignore
      }
      resolve(result)
    }

    socket.on('connect', () => {
      tcpConnected = true
    })

    socket.on('data', (chunk) => {
      banner += chunk.toString('utf8')
      if (banner.includes('\n')) {
        finish({
          ok: true,
          tcpConnected: true,
          latencyMs: Date.now() - startedAt,
          banner: banner.split(/\r?\n/)[0].trim().slice(0, 120),
        })
      }
    })

    socket.on('timeout', () => {
      finish({
        ok: tcpConnected,
        tcpConnected,
        latencyMs: Date.now() - startedAt,
        banner: banner.trim().slice(0, 120),
        reason: tcpConnected
          ? 'TCP connected, but server did not send greeting banner within timeout'
          : `TCP SYN timed out after ${timeoutMs}ms (port ${port} unreachable or filtered by firewall)`,
      })
    })

    socket.on('error', (err) => {
      finish({
        ok: false,
        tcpConnected,
        latencyMs: Date.now() - startedAt,
        banner: '',
        reason: err.message,
      })
    })
  })
}

/**
 * Writes an ephemeral 0600 lftp script file, executes `lftp -f`, and always deletes the file afterward.
 */
async function executeLftpScript(scriptContent) {
  const tmpFile = path.join(
    os.tmpdir(),
    `castallio-lftp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.lftp`
  )
  await fs.writeFile(tmpFile, scriptContent, { encoding: 'utf8', mode: 0o600 })

  try {
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn('lftp', ['-f', tmpFile], {
        stdio: 'inherit',
      })
      child.on('error', reject)
      child.on('close', (code) => resolve(code ?? 1))
    })
    return exitCode === 0
  } finally {
    await fs.unlink(tmpFile).catch(() => {})
  }
}

export async function runDeploy() {
  const { host, port, protocol } = parseFtpServer(
    process.env.FTP_SERVER,
    process.env.FTP_PROTOCOL,
    process.env.FTP_PORT
  )
  const user = String(process.env.FTP_USERNAME || '').trim()
  const password = String(process.env.FTP_PASSWORD || '')
  const rawServerDir = String(process.env.FTP_SERVER_DIR || './').trim()
  const localDir = path.resolve(process.cwd(), process.env.FTP_LOCAL_DIR || './dist')

  if (!user) throw new Error('Missing required environment variable: FTP_USERNAME')
  if (!password) throw new Error('Missing required environment variable: FTP_PASSWORD')

  const stat = await fs.stat(localDir).catch(() => null)
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Local build directory does not exist: ${localDir}`)
  }

  const hasHtaccess = await fs
    .access(path.join(localDir, '.htaccess'))
    .then(() => true)
    .catch(() => false)
  const hasAssetlinks = await fs
    .access(path.join(localDir, '.well-known', 'assetlinks.json'))
    .then(() => true)
    .catch(() => false)

  const existingLocalManagedDirs = []
  for (const subdir of MANAGED_CLEANUP_DIRS) {
    const subStat = await fs.stat(path.join(localDir, subdir)).catch(() => null)
    if (subStat?.isDirectory()) {
      existingLocalManagedDirs.push(subdir)
    }
  }

  let targetHost = await resolveIpv4(host)
  let targetPort = port
  let targetProtocol = protocol

  console.log(`[deploy] Running TCP preflight check on ${targetHost}:${targetPort} (${targetProtocol})...`)
  let probe = await probeTcpBanner(targetHost, targetPort, 10_000)

  // Retry once after 3s if initial TCP packet dropped transiently
  if (!probe.ok) {
    console.warn(`[deploy] Initial preflight notice: ${probe.reason}. Retrying in 3s...`)
    await new Promise((r) => setTimeout(r, 3000))
    probe = await probeTcpBanner(targetHost, targetPort, 12_000)
  }

  // Fallback 1: If FTP_SERVER was bare domain (e.g. castallioone.com), try ftp.castallioone.com
  if (!probe.ok && targetProtocol !== 'sftp') {
    const altFtpHost = await resolveIpv4('ftp.castallioone.com')
    if (altFtpHost && altFtpHost !== targetHost) {
      console.log(`[deploy] Probing alternate FTP hostname (${altFtpHost}:${targetPort})...`)
      const altProbe = await probeTcpBanner(altFtpHost, targetPort, 10_000)
      if (altProbe.ok) {
        targetHost = altFtpHost
        probe = altProbe
      }
    }
  }

  // Fallback 2: If port 21 is blocked/filtered by firewall, check Hostinger SFTP port 65002!
  if (!probe.ok && targetPort === 21) {
    console.log(
      `[deploy] Port 21 unreachable (${probe.reason}). Checking Hostinger SSH/SFTP port ${HOSTINGER_SFTP_PORT} on ${targetHost}...`
    )
    const sftpProbe = await probeTcpBanner(targetHost, HOSTINGER_SFTP_PORT, 10_000)
    if (sftpProbe.ok) {
      console.log(
        `[deploy] Port ${HOSTINGER_SFTP_PORT} is OPEN (${sftpProbe.latencyMs}ms, banner: ${sftpProbe.banner})! Switching to SFTP...`
      )
      targetPort = HOSTINGER_SFTP_PORT
      targetProtocol = 'sftp'
      probe = sftpProbe
    }
  }

  if (probe.ok) {
    console.log(
      `[deploy] Preflight OK (${probe.latencyMs}ms)${probe.banner ? ` — Banner: ${probe.banner}` : ''}`
    )
  } else {
    console.error(
      `\n[deploy] NETWORK PREFLIGHT WARNING: Neither FTP port ${port} nor Hostinger SFTP port ${HOSTINGER_SFTP_PORT} responded on ${targetHost}.\n` +
        `Reason: ${probe.reason}\n` +
        `How to verify in Hostinger hPanel:\n` +
        `  1. Open hPanel -> Websites -> Manage (castallioone.com) -> Files -> FTP Accounts.\n` +
        `  2. Confirm "FTP Status" is Active and compare the "FTP IP" shown there against your GitHub Secret FTP_SERVER (currently resolving to ${targetHost}).\n` +
        `  3. Alternatively, enable "SSH Access" in hPanel (port 65002) and set GitHub Secret FTP_SERVER to sftp://<HOSTINGER_IP>:65002 using your main hosting username & password.\n`
    )
  }

  const attempts =
    targetProtocol === 'sftp'
      ? [{ label: `SFTP (${targetHost}:${targetPort})`, sslMode: 'sftp' }]
      : targetProtocol === 'ftps'
      ? [
          { label: 'Explicit FTPS (required)', sslMode: 'tls-required' },
          { label: 'Explicit FTPS (control-only TLS)', sslMode: 'tls-optional' },
          { label: 'Plain FTP', sslMode: 'plain' },
        ]
      : [
          { label: 'Plain FTP (IPv4 classic PASV)', sslMode: 'plain' },
          { label: 'FTPS (control-only TLS, classic PASV)', sslMode: 'tls-optional' },
          { label: 'Explicit FTPS (full TLS)', sslMode: 'tls-required' },
        ]

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i]
    console.log(`[deploy] Starting deployment via lftp [${attempt.label}]...`)
    const script = generateLftpScript({
      host: targetHost,
      port: targetPort,
      protocol: targetProtocol,
      sslMode: attempt.sslMode,
      user,
      password,
      remoteDir: rawServerDir,
      localDir,
      existingLocalManagedDirs,
      hasHtaccess,
      hasAssetlinks,
    })

    const succeeded = await executeLftpScript(script)
    if (succeeded) {
      console.log(`[deploy] Hostinger deployment succeeded via ${attempt.label}!`)
      return
    }

    if (i < attempts.length - 1) {
      console.warn(`[deploy] Attempt "${attempt.label}" exited non-zero; trying fallback mode...`)
    }
  }

  throw new Error('All lftp deployment attempts failed. Check the preflight and lftp logs above.')
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMainModule) {
  runDeploy().catch((err) => {
    console.error('[deploy] Deployment failed:', err.message || err)
    process.exit(1)
  })
}
