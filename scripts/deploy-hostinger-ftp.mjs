#!/usr/bin/env node
/**
 * Resilient Hostinger FTP/FTPS Deployment Script for Castallio One
 *
 * Replaces SamKirkland/FTP-Deploy-Action@v4.3.5 to permanently eliminate:
 *   1. FTPError: 550 /jobs/<state>/<city>/<role>: No such file or directory
 *      (caused by top-down recursive parent directory deletion followed by child deletion)
 *   2. IPv6 dual-stack control/data socket timeouts on GitHub Actions ubuntu-latest runners
 *      (enforces IPv4 via dns.setDefaultResultOrder('ipv4first'), dns.lookup family:4, and client.ftp.ipFamily = 4)
 *   3. GitHub Actions Node.js 20 deprecation warnings
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import dns from 'node:dns'
import { createRequire } from 'node:module'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

// Always prefer IPv4 on GitHub Actions runners so dual-stack AAAA records never stall FTP sockets
dns.setDefaultResultOrder('ipv4first')

const MANIFEST_FILENAME = '.castallio-deploy-manifest.json'
const LEGACY_STATE_FILES = ['.ftp-deploy-sync-state.json', '.ftp-deploy-sync-state-v2.json']
/** Subdirectories fully owned by the Vite + SEO build where stale files/folders should be pruned. */
export const MANAGED_CLEANUP_DIRS = ['assets', 'jobs', 'blog']

/**
 * Loads basic-ftp either from isolated /tmp/ftp-deployer prefix (CI) or standard node_modules.
 */
async function loadBasicFtp() {
  const prefix = process.env.FTP_DEPLOYER_PREFIX || '/tmp/ftp-deployer'
  const isolatedModPkg = path.join(prefix, 'node_modules', 'basic-ftp', 'package.json')

  try {
    await fs.access(isolatedModPkg)
    const req = createRequire(isolatedModPkg)
    return req('basic-ftp')
  } catch {
    return await import('basic-ftp')
  }
}

/**
 * Parses FTP_SERVER and optional FTP_PROTOCOL / FTP_PORT into host, port, and protocol preference.
 * Matches SamKirkland/FTP-Deploy-Action defaults: plain 'ftp' on port 21 unless 'ftps://' or FTP_PROTOCOL='ftps' is specified.
 */
export function parseFtpServer(rawServer, rawProtocol = '', rawPort = '') {
  const trimmed = String(rawServer || '').trim()
  if (!trimmed) {
    throw new Error('Missing required environment variable: FTP_SERVER')
  }

  let protocol = String(rawProtocol || '').trim().toLowerCase()
  let withoutProto = trimmed

  if (/^ftps:\/\//i.test(withoutProto)) {
    if (!protocol) protocol = 'ftps'
    withoutProto = withoutProto.replace(/^ftps:\/\//i, '')
  } else if (/^ftp:\/\//i.test(withoutProto)) {
    if (!protocol) protocol = 'ftp'
    withoutProto = withoutProto.replace(/^ftp:\/\//i, '')
  }

  if (!protocol) {
    protocol = 'ftp'
  }

  // Strip any trailing path segments accidentally appended to FTP_SERVER
  const hostPortPart = withoutProto.split('/')[0].trim()
  let host = hostPortPart
  let port = Number.parseInt(String(rawPort || '').trim(), 10)
  if (Number.isNaN(port) || port <= 0) {
    port = protocol === 'ftps-legacy' ? 990 : 21
  }

  const colonIdx = hostPortPart.lastIndexOf(':')
  if (colonIdx > 0) {
    const candidatePort = Number.parseInt(hostPortPart.slice(colonIdx + 1), 10)
    if (!Number.isNaN(candidatePort) && candidatePort > 0) {
      host = hostPortPart.slice(0, colonIdx)
      port = candidatePort
    }
  }

  return { host, port, protocol }
}

/**
 * Resolves a hostname to its IPv4 address so FTP control & PASV sockets never hang on IPv6.
 */
async function resolveIpv4Host(hostname) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    return hostname
  }
  try {
    const res = await dns.promises.lookup(hostname, { family: 4 })
    if (res?.address) {
      return res.address
    }
  } catch (err) {
    console.warn(`[ftp-deploy] IPv4 DNS lookup note for ${hostname}: ${err.message}`)
  }
  return hostname
}

/**
 * Joins POSIX remote FTP paths cleanly without double slashes.
 */
export function joinRemotePosix(baseDir, relPosix = '') {
  const cleanBase = !baseDir || baseDir === '.' || baseDir === './'
    ? '/'
    : ('/' + String(baseDir).replace(/\\/g, '/')).replace(/\/+/g, '/').replace(/\/$/, '') || '/'

  const cleanRel = String(relPosix || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')

  if (!cleanRel) return cleanBase
  return cleanBase === '/' ? `/${cleanRel}` : `${cleanBase}/${cleanRel}`
}

/**
 * Computes path depth for sorting directories strictly deepest-first (bottom-up) during RMD cleanup.
 */
export function getPosixDepth(relPosix) {
  const clean = String(relPosix || '').replace(/^\/+|\/+$/g, '')
  if (!clean) return 0
  return clean.split('/').length
}

/**
 * Returns true if an FTP error is a 550 "No such file or directory" / missing path response.
 */
export function isFtpIgnorableDeleteError(err) {
  if (!err) return false
  const code = Number(err.code)
  const msg = String(err.message || '')
  return code === 550 || /\b550\b/.test(msg)
}

/**
 * Plans uploads and safe bottom-up deletions.
 */
export function buildSyncPlan({
  localFiles,
  localDirs,
  prevManifestFiles = {},
  remoteManagedTree = { files: new Set(), dirs: new Set() },
  remoteRootFiles = new Set(),
}) {
  const filesToUpload = []

  for (const [relPath, meta] of localFiles.entries()) {
    const prevHash = prevManifestFiles[relPath]
    const topSegment = relPath.includes('/') ? relPath.split('/')[0] : ''
    const isInManagedSubdir = MANAGED_CLEANUP_DIRS.includes(topSegment)

    const existsRemotely = isInManagedSubdir
      ? remoteManagedTree.files.has(relPath)
      : !relPath.includes('/')
      ? remoteRootFiles.has(relPath)
      : true

    if (!prevHash || prevHash !== meta.sha256 || !existsRemotely) {
      filesToUpload.push({ relPath, ...meta })
    }
  }

  filesToUpload.sort((a, b) => a.relPath.localeCompare(b.relPath))

  const filesToDelete = []
  for (const remoteFile of remoteManagedTree.files) {
    if (!localFiles.has(remoteFile)) {
      filesToDelete.push(remoteFile)
    }
  }
  filesToDelete.sort((a, b) => getPosixDepth(b) - getPosixDepth(a) || a.localeCompare(b))

  const dirsToDelete = []
  for (const remoteDir of remoteManagedTree.dirs) {
    if (!localDirs.has(remoteDir) && !MANAGED_CLEANUP_DIRS.includes(remoteDir)) {
      dirsToDelete.push(remoteDir)
    }
  }
  dirsToDelete.sort((a, b) => getPosixDepth(b) - getPosixDepth(a) || b.localeCompare(a))

  return {
    filesToUpload,
    filesToDelete,
    dirsToDelete,
  }
}

/**
 * Recursively scans local dist directory and computes SHA-256 hashes.
 */
async function scanLocalDirectory(rootDir) {
  const localFiles = new Map()
  const localDirs = new Set()

  async function walk(currentAbs, relPrefix) {
    const entries = await fs.readdir(currentAbs, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === MANIFEST_FILENAME || LEGACY_STATE_FILES.includes(entry.name)) {
        continue
      }
      const absPath = path.join(currentAbs, entry.name)
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name

      if (entry.isDirectory()) {
        localDirs.add(relPosix)
        await walk(absPath, relPosix)
      } else if (entry.isFile()) {
        const buf = await fs.readFile(absPath)
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
        localFiles.set(relPosix, {
          absPath,
          sha256,
          size: buf.byteLength,
        })
      }
    }
  }

  await walk(rootDir, '')
  return { localFiles, localDirs }
}

/**
 * Recursively lists files and directories inside a specific managed remote directory.
 */
async function scanRemoteManagedSubtree(client, baseRemoteDir, relSubdir, acc) {
  const targetRemotePath = joinRemotePosix(baseRemoteDir, relSubdir)
  let list
  try {
    list = await client.list(targetRemotePath)
  } catch (err) {
    if (isFtpIgnorableDeleteError(err)) {
      return
    }
    throw err
  }

  acc.dirs.add(relSubdir)

  for (const item of list) {
    if (!item.name || item.name === '.' || item.name === '..') continue
    const childRel = `${relSubdir}/${item.name}`
    if (item.isDirectory) {
      acc.dirs.add(childRel)
      await scanRemoteManagedSubtree(client, baseRemoteDir, childRel, acc)
    } else if (item.isFile) {
      acc.files.add(childRel)
    }
  }
}

/**
 * Connects and authenticates a basic-ftp client over IPv4.
 * Follows SamKirkland/FTP-Deploy-Action protocol ordering:
 *   - Default ('ftp'): connects with secure:false first; falls back to Explicit FTPS only if server demands TLS.
 *   - Explicit ('ftps'): connects with secure:true; falls back to plain FTP only if TLS handshake fails.
 *   - Legacy ('ftps-legacy'): connects with secure:'implicit'.
 */
async function connectFtpClient(ftpModule, config) {
  const createIpv4Client = () => {
    const c = new ftpModule.Client(45_000)
    c.ftp.verbose = false
    c.ftp.ipFamily = 4
    return c
  }

  const secureModes =
    config.protocol === 'ftps-legacy'
      ? ['implicit']
      : config.protocol === 'ftps'
      ? [true, false]
      : [false, true]

  let lastError = null

  for (const secureMode of secureModes) {
    const client = createIpv4Client()
    const modeLabel =
      secureMode === 'implicit' ? 'Implicit FTPS' : secureMode === true ? 'Explicit FTPS' : 'Plain FTP'
    try {
      await client.access({
        host: config.connectHost,
        port: config.port,
        user: config.user,
        password: config.password,
        secure: secureMode,
        ...(secureMode
          ? {
              secureOptions: {
                rejectUnauthorized: false,
                servername: config.originalHost,
              },
            }
          : {}),
      })
      return { client, modeLabel }
    } catch (err) {
      lastError = err
      client.close()
      if (secureModes.length > 1) {
        console.log(`[ftp-deploy] ${modeLabel} attempt failed (${err.message}); trying next mode...`)
      }
    }
  }

  throw lastError || new Error('Unable to connect to FTP server')
}

/**
 * Downloads previous SHA-256 manifest from Hostinger if available.
 */
async function downloadRemoteManifest(client, baseRemoteDir) {
  const chunks = []
  const { Writable } = await import('node:stream')
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk))
      cb()
    },
  })

  try {
    await client.cd(baseRemoteDir)
    await client.downloadTo(sink, MANIFEST_FILENAME)
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (parsed && typeof parsed.files === 'object' && parsed.files !== null) {
      return parsed.files
    }
  } catch {
    // First run or manifest not present yet — treat as clean slate
  }
  return {}
}

/**
 * Main deployment entrypoint.
 */
export async function runFtpDeploy() {
  const ftpModule = await loadBasicFtp()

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

  console.log(`[ftp-deploy] Scanning local build artifacts in ${localDir}...`)
  const { localFiles, localDirs } = await scanLocalDirectory(localDir)
  console.log(`[ftp-deploy] Found ${localFiles.size} local files across ${localDirs.size} directories.`)

  const connectHost = await resolveIpv4Host(host)
  console.log(`[ftp-deploy] Connecting to ${host} (IPv4: ${connectHost}:${port}, protocol: ${protocol})...`)

  const connConfig = {
    originalHost: host,
    connectHost,
    port,
    protocol,
    user,
    password,
  }

  let { client, modeLabel } = await connectFtpClient(ftpModule, connConfig)
  console.log(`[ftp-deploy] Connected via ${modeLabel}.`)

  const resolveBaseDir = async (activeClient) => {
    if (rawServerDir && rawServerDir !== '.' && rawServerDir !== './') {
      await activeClient.ensureDir(rawServerDir)
    }
    return await activeClient.pwd()
  }

  const reconnect = async () => {
    try {
      client.close()
    } catch {
      // ignore close errors
    }
    const next = await connectFtpClient(ftpModule, connConfig)
    client = next.client
    return await resolveBaseDir(client)
  }

  const withRetry = async (label, fn) => {
    let lastErr
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await fn()
      } catch (err) {
        lastErr = err
        console.warn(`[ftp-deploy] Retry ${attempt}/3 for ${label}: ${err.message}`)
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 1200 * attempt))
          baseRemoteDir = await reconnect()
        }
      }
    }
    throw lastErr
  }

  let baseRemoteDir = await resolveBaseDir(client)
  console.log(`[ftp-deploy] Target remote base directory: ${baseRemoteDir}`)

  try {
    // 1. Read previous manifest & inspect live remote root + managed trees
    const prevManifestFiles = await downloadRemoteManifest(client, baseRemoteDir)

    const remoteRootFiles = new Set()
    const rootListing = await withRetry('list root', async () => {
      await client.cd(baseRemoteDir)
      return await client.list(baseRemoteDir)
    })
    const existingTopDirs = new Set()
    for (const item of rootListing) {
      if (item.isFile) remoteRootFiles.add(item.name)
      if (item.isDirectory) existingTopDirs.add(item.name)
    }

    const remoteManagedTree = { files: new Set(), dirs: new Set() }
    for (const managedDir of MANAGED_CLEANUP_DIRS) {
      if (existingTopDirs.has(managedDir)) {
        await withRetry(`scan remote ${managedDir}/`, async () => {
          await client.cd(baseRemoteDir)
          await scanRemoteManagedSubtree(client, baseRemoteDir, managedDir, remoteManagedTree)
        })
      }
    }

    // 2. Build deterministic sync plan
    const plan = buildSyncPlan({
      localFiles,
      localDirs,
      prevManifestFiles,
      remoteManagedTree,
      remoteRootFiles,
    })

    console.log(
      `[ftp-deploy] Sync plan: ${plan.filesToUpload.length} to upload, ${plan.filesToDelete.length} stale files to delete, ${plan.dirsToDelete.length} stale directories to prune.`
    )

    // 3. Upload new/modified files
    const ensuredDirs = new Set()
    let uploadedCount = 0

    for (const file of plan.filesToUpload) {
      const slashIdx = file.relPath.lastIndexOf('/')
      const relDir = slashIdx >= 0 ? file.relPath.slice(0, slashIdx) : ''
      const fileName = slashIdx >= 0 ? file.relPath.slice(slashIdx + 1) : file.relPath
      const targetRemoteDir = joinRemotePosix(baseRemoteDir, relDir)

      await withRetry(`upload ${file.relPath}`, async () => {
        if (!ensuredDirs.has(targetRemoteDir)) {
          await client.cd(baseRemoteDir)
          if (relDir) {
            await client.ensureDir(targetRemoteDir)
          }
          ensuredDirs.add(targetRemoteDir)
        } else {
          await client.cd(targetRemoteDir)
        }
        await client.uploadFrom(file.absPath, fileName)
      })

      uploadedCount++
      if (uploadedCount % 25 === 0 || uploadedCount === plan.filesToUpload.length) {
        console.log(`[ftp-deploy] Uploaded ${uploadedCount}/${plan.filesToUpload.length} files...`)
      }
    }

    // 4. Delete stale files in managed folders (550 missing is always ignored cleanly)
    for (const staleFile of plan.filesToDelete) {
      const remoteFilePath = joinRemotePosix(baseRemoteDir, staleFile)
      try {
        await client.cd(baseRemoteDir)
        await client.remove(remoteFilePath)
        console.log(`[ftp-deploy] Deleted stale file: ${staleFile}`)
      } catch (err) {
        if (!isFtpIgnorableDeleteError(err)) {
          console.warn(`[ftp-deploy] Warning deleting file ${staleFile}: ${err.message}`)
        }
      }
    }

    // 5. Prune stale directories STRICTLY BOTTOM-UP using single-dir RMD (never recursive parent-first!)
    for (const staleDir of plan.dirsToDelete) {
      const remoteDirPath = joinRemotePosix(baseRemoteDir, staleDir)
      try {
        await client.cd(baseRemoteDir)
        await client.send(`RMD ${remoteDirPath}`)
        console.log(`[ftp-deploy] Removed stale directory: ${staleDir}`)
      } catch (err) {
        if (!isFtpIgnorableDeleteError(err)) {
          console.warn(`[ftp-deploy] Note skipping directory ${staleDir}: ${err.message}`)
        }
      }
    }

    // 6. Remove legacy FTP-Deploy-Action sync state files if still present
    for (const legacyFile of LEGACY_STATE_FILES) {
      if (remoteRootFiles.has(legacyFile)) {
        try {
          await client.cd(baseRemoteDir)
          await client.remove(joinRemotePosix(baseRemoteDir, legacyFile))
        } catch {
          // ignore
        }
      }
    }

    // 7. Upload updated SHA-256 manifest
    const nextManifest = {
      version: 1,
      deployedAt: new Date().toISOString(),
      files: Object.fromEntries(
        Array.from(localFiles.entries()).map(([relPath, meta]) => [relPath, meta.sha256])
      ),
    }
    const manifestBuffer = Buffer.from(JSON.stringify(nextManifest, null, 2), 'utf8')
    await withRetry('upload deploy manifest', async () => {
      await client.cd(baseRemoteDir)
      await client.uploadFrom(Readable.from([manifestBuffer]), MANIFEST_FILENAME)
    })

    console.log('[ftp-deploy] Hostinger FTP deployment completed successfully!')
  } finally {
    client.close()
  }
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isMainModule) {
  runFtpDeploy().catch((err) => {
    console.error('[ftp-deploy] Deployment failed:', err)
    process.exit(1)
  })
}
