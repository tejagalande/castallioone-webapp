#!/usr/bin/env node
/**
 * Resilient Hostinger FTP/FTPS Deployment Script for Castallio One
 *
 * Replaces SamKirkland/FTP-Deploy-Action@v4.3.5 to permanently eliminate:
 *   1. FTPError: 550 /jobs/<state>/<city>/<role>: No such file or directory
 *      (caused by top-down recursive parent directory deletion followed by child deletion)
 *   2. Corrupted .ftp-deploy-sync-state*.json desyncs when jobs expire
 *   3. GitHub Actions Node.js 20 deprecation warnings
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

const MANIFEST_FILENAME = '.castallio-deploy-manifest.json'
const LEGACY_STATE_FILES = ['.ftp-deploy-sync-state.json', '.ftp-deploy-sync-state-v2.json']
/** Subdirectories fully owned by the Vite + SEO build where stale files/folders should be pruned. */
export const MANAGED_CLEANUP_DIRS = ['assets', 'jobs', 'blog']

/**
 * Parses FTP_SERVER into a clean host and port (strips ftp://, ftps://, trailing slashes).
 */
export function parseFtpServer(rawServer) {
  const trimmed = String(rawServer || '').trim()
  if (!trimmed) {
    throw new Error('Missing required environment variable: FTP_SERVER')
  }

  let explicitFtps = false
  let withoutProto = trimmed
  if (/^ftps:\/\//i.test(withoutProto)) {
    explicitFtps = true
    withoutProto = withoutProto.replace(/^ftps:\/\//i, '')
  } else if (/^ftp:\/\//i.test(withoutProto)) {
    withoutProto = withoutProto.replace(/^ftp:\/\//i, '')
  }

  // Strip any trailing path segments accidentally appended to FTP_SERVER
  const hostPortPart = withoutProto.split('/')[0].trim()
  const colonIdx = hostPortPart.lastIndexOf(':')
  if (colonIdx > 0) {
    const host = hostPortPart.slice(0, colonIdx)
    const parsedPort = Number.parseInt(hostPortPart.slice(colonIdx + 1), 10)
    if (!Number.isNaN(parsedPort) && parsedPort > 0) {
      return { host, port: parsedPort, explicitFtps }
    }
  }

  return { host: hostPortPart, port: 21, explicitFtps }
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
 * Plans uploads and safe bottom-up deletions given:
 *   - localFiles: Map<relPosixPath, { absPath, sha256, size }>
 *   - localDirs: Set<relPosixDir>
 *   - prevManifestFiles: Record<relPosixPath, string (sha256)>
 *   - remoteManagedTree: { files: Set<relPosixPath>, dirs: Set<relPosixDir> }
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

    // Verify existence on remote server in addition to manifest hash so manually deleted
    // remote folders are always self-healed automatically.
    const existsRemotely = isInManagedSubdir
      ? remoteManagedTree.files.has(relPath)
      : !relPath.includes('/')
      ? remoteRootFiles.has(relPath)
      : true

    if (!prevHash || prevHash !== meta.sha256 || !existsRemotely) {
      filesToUpload.push({ relPath, ...meta })
    }
  }

  // Sort uploads shallow-to-deep for predictable parent directory creation
  filesToUpload.sort((a, b) => a.relPath.localeCompare(b.relPath))

  // Stale files in managed directories (assets/, jobs/, blog/) that exist remotely but not locally
  const filesToDelete = []
  for (const remoteFile of remoteManagedTree.files) {
    if (!localFiles.has(remoteFile)) {
      filesToDelete.push(remoteFile)
    }
  }
  filesToDelete.sort((a, b) => getPosixDepth(b) - getPosixDepth(a) || a.localeCompare(b))

  // Stale directories in managed directories — sorted STRICTLY BOTTOM-UP (deepest first!)
  // so child directories are always removed before parent directories, never triggering 550!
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
 * Missing directories (550) are gracefully treated as empty.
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
 * Connects and authenticates a basic-ftp client, preferring Explicit FTPS and falling back to plain FTP.
 */
async function connectFtpClient(ftpModule, config) {
  const createClient = () => {
    const c = new ftpModule.Client(60_000)
    c.ftp.verbose = false
    return c
  }

  // 1. Try Explicit FTPS (TLS) with loose cert verification (standard on Hostinger shared hosting)
  const tlsClient = createClient()
  try {
    await tlsClient.access({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      secure: true,
      secureOptions: { rejectUnauthorized: false },
    })
    return { client: tlsClient, secure: true }
  } catch (tlsErr) {
    tlsClient.close()
    if (config.explicitFtps) {
      throw tlsErr
    }
    console.log(`[ftp-deploy] Explicit FTPS unavailable (${tlsErr.message}); falling back to plain FTP...`)
  }

  // 2. Fallback to standard FTP
  const plainClient = createClient()
  await plainClient.access({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    secure: false,
  })
  return { client: plainClient, secure: false }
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
  const ftpModule = await import('basic-ftp')

  const { host, port, explicitFtps } = parseFtpServer(process.env.FTP_SERVER)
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

  const connConfig = { host, port, explicitFtps, user, password }
  let { client, secure } = await connectFtpClient(ftpModule, connConfig)
  console.log(`[ftp-deploy] Connected to ${host}:${port} (${secure ? 'FTPS/TLS' : 'FTP'}).`)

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

    // 3. Upload new/modified files (grouped by directory to minimize CWD round-trips)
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
