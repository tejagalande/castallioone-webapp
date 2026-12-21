import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseFtpServer,
  joinRemotePosix,
  getPosixDepth,
  isFtpIgnorableDeleteError,
  buildSyncPlan,
} from '../deploy-hostinger-ftp.mjs'

test('parseFtpServer strips protocols, paths, and parses custom ports', () => {
  assert.deepEqual(parseFtpServer('ftp.castallioone.com'), {
    host: 'ftp.castallioone.com',
    port: 21,
    protocol: 'ftp',
  })
  assert.deepEqual(parseFtpServer('ftp://185.20.10.5/public_html'), {
    host: '185.20.10.5',
    port: 21,
    protocol: 'ftp',
  })
  assert.deepEqual(parseFtpServer('ftps://ftp.hostinger.com:2121/'), {
    host: 'ftp.hostinger.com',
    port: 2121,
    protocol: 'ftps',
  })
  assert.deepEqual(parseFtpServer('ftp.hostinger.com', 'ftps-legacy'), {
    host: 'ftp.hostinger.com',
    port: 990,
    protocol: 'ftps-legacy',
  })
})

test('joinRemotePosix anchors cleanly at / or /public_html without double slashes', () => {
  assert.equal(joinRemotePosix('/', 'jobs/karnataka/bengaluru'), '/jobs/karnataka/bengaluru')
  assert.equal(joinRemotePosix('./', '/jobs/karnataka/'), '/jobs/karnataka')
  assert.equal(
    joinRemotePosix('/public_html/', 'jobs/karnataka/bengaluru/plumbing-engineer'),
    '/public_html/jobs/karnataka/bengaluru/plumbing-engineer'
  )
})

test('buildSyncPlan deletes nested expired job directories strictly bottom-up (deepest first)', () => {
  const localFiles = new Map([
    ['index.html', { absPath: '/dist/index.html', sha256: 'hash-index', size: 100 }],
    ['jobs/index.html', { absPath: '/dist/jobs/index.html', sha256: 'hash-jobs', size: 200 }],
  ])
  const localDirs = new Set(['jobs'])

  const prevManifestFiles = {
    'index.html': 'hash-index',
    'jobs/index.html': 'old-hash-jobs',
    'jobs/karnataka/index.html': 'h1',
    'jobs/karnataka/bengaluru/index.html': 'h2',
    'jobs/karnataka/bengaluru/plumbing-engineer/index.html': 'h3',
  }

  const remoteManagedTree = {
    files: new Set([
      'jobs/index.html',
      'jobs/karnataka/index.html',
      'jobs/karnataka/bengaluru/index.html',
      'jobs/karnataka/bengaluru/plumbing-engineer/index.html',
    ]),
    dirs: new Set([
      'jobs',
      'jobs/karnataka',
      'jobs/karnataka/bengaluru',
      'jobs/karnataka/bengaluru/plumbing-engineer',
    ]),
  }

  const remoteRootFiles = new Set(['index.html', 'google12345.html'])

  const plan = buildSyncPlan({
    localFiles,
    localDirs,
    prevManifestFiles,
    remoteManagedTree,
    remoteRootFiles,
  })

  // Unchanged index.html is skipped; updated jobs/index.html is uploaded
  assert.deepEqual(
    plan.filesToUpload.map((f) => f.relPath),
    ['jobs/index.html']
  )

  // Stale files inside jobs/karnataka/... are scheduled for deletion, while untracked root google12345.html is untouched
  assert.deepEqual(plan.filesToDelete, [
    'jobs/karnataka/bengaluru/plumbing-engineer/index.html',
    'jobs/karnataka/bengaluru/index.html',
    'jobs/karnataka/index.html',
  ])

  // CRITICAL: Directories MUST be pruned bottom-up (plumbing-engineer -> bengaluru -> karnataka)
  // so parent directory removal never races ahead of child directory removal (which caused FTPError 550)
  assert.deepEqual(plan.dirsToDelete, [
    'jobs/karnataka/bengaluru/plumbing-engineer',
    'jobs/karnataka/bengaluru',
    'jobs/karnataka',
  ])
  assert.ok(
    getPosixDepth(plan.dirsToDelete[0]) > getPosixDepth(plan.dirsToDelete[1]) &&
      getPosixDepth(plan.dirsToDelete[1]) > getPosixDepth(plan.dirsToDelete[2])
  )
})

test('buildSyncPlan self-heals files missing remotely even when manifest hash matches', () => {
  const localFiles = new Map([
    [
      'jobs/maharashtra/pune/architect/index.html',
      { absPath: '/dist/jobs/maharashtra/pune/architect/index.html', sha256: 'same-hash', size: 120 },
    ],
  ])
  const localDirs = new Set([
    'jobs',
    'jobs/maharashtra',
    'jobs/maharashtra/pune',
    'jobs/maharashtra/pune/architect',
  ])

  const plan = buildSyncPlan({
    localFiles,
    localDirs,
    prevManifestFiles: { 'jobs/maharashtra/pune/architect/index.html': 'same-hash' },
    remoteManagedTree: { files: new Set(), dirs: new Set() },
    remoteRootFiles: new Set(),
  })

  assert.equal(plan.filesToUpload.length, 1)
  assert.equal(plan.filesToUpload[0].relPath, 'jobs/maharashtra/pune/architect/index.html')
})

test('isFtpIgnorableDeleteError recognizes 550 responses cleanly', () => {
  assert.equal(
    isFtpIgnorableDeleteError({
      code: 550,
      message: '550 /jobs/karnataka/bengaluru/plumbing-engineer: No such file or directory',
    }),
    true
  )
  assert.equal(isFtpIgnorableDeleteError(new Error('FTPError: 550 No such file')), true)
  assert.equal(isFtpIgnorableDeleteError({ code: 530, message: 'Login authentication failed' }), false)
})
