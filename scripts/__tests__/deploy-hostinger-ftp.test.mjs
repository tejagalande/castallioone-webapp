import test from 'node:test'
import assert from 'node:assert/strict'
import {
  escapeLftpQuoted,
  parseFtpServer,
  normalizeRemoteServerDir,
  generateLftpScript,
} from '../deploy-hostinger-ftp.mjs'

test('parseFtpServer handles ftp, ftps, and Hostinger sftp (port 65002) protocols', () => {
  assert.deepEqual(parseFtpServer('ftp.castallioone.com'), {
    host: 'ftp.castallioone.com',
    port: 21,
    protocol: 'ftp',
  })
  assert.deepEqual(parseFtpServer('ftp://89.116.133.19/public_html'), {
    host: '89.116.133.19',
    port: 21,
    protocol: 'ftp',
  })
  assert.deepEqual(parseFtpServer('ftps://ftp.hostinger.com:2121/'), {
    host: 'ftp.hostinger.com',
    port: 2121,
    protocol: 'ftps',
  })
  assert.deepEqual(parseFtpServer('sftp://89.116.133.19:65002'), {
    host: '89.116.133.19',
    port: 65002,
    protocol: 'sftp',
  })
  assert.deepEqual(parseFtpServer('89.116.133.19:65002'), {
    host: '89.116.133.19',
    port: 65002,
    protocol: 'sftp',
  })
})

test('escapeLftpQuoted safely escapes backslashes and double quotes without altering $ or ;', () => {
  assert.equal(escapeLftpQuoted('P@ss"w\\ord$123;,#!'), 'P@ss\\"w\\\\ord$123;,#!')
})

test('normalizeRemoteServerDir normalizes ./ and trailing slashes', () => {
  assert.equal(normalizeRemoteServerDir('./'), '')
  assert.equal(normalizeRemoteServerDir('.'), '')
  assert.equal(normalizeRemoteServerDir('/public_html/'), '/public_html')
  assert.equal(normalizeRemoteServerDir('domains/castallioone.com/public_html/'), 'domains/castallioone.com/public_html')
})

test('generateLftpScript enforces IPv4, classic PASV (prefer-epsv no), preserves root files, and prunes managed dirs', () => {
  const script = generateLftpScript({
    host: '89.116.133.19',
    port: 21,
    protocol: 'ftp',
    sslMode: 'plain',
    user: 'u123456789',
    password: 'My"Secret$Pass',
    remoteDir: './',
    localDir: '/home/runner/work/app/dist',
    existingLocalManagedDirs: ['assets', 'jobs', 'blog'],
    hasHtaccess: true,
    hasAssetlinks: true,
  })

  // Enforces IPv4 & disables EPSV
  assert.match(script, /set dns:order "inet"/)
  assert.match(script, /set ftp:prefer-epsv no/)
  assert.match(script, /set ftp:ssl-allow no/)

  // Properly escapes double quote in password
  assert.match(script, /open -u "u123456789","My\\"Secret\$Pass" "ftp:\/\/89\.116\.133\.19:21"/)

  // Step 1: Uploads new assets/ first without --delete
  assert.match(
    script,
    /mirror --reverse --transfer-all --verbose --parallel=3 "\/home\/runner\/work\/app\/dist\/assets\/" "assets"/
  )

  // Step 2: Root mirror uses --transfer-all (never --ignore-time alone) and does NOT pass --delete
  assert.match(
    script,
    /mirror --reverse --transfer-all --verbose --parallel=3 --exclude "\^assets\/" --exclude "\^jobs\/" --exclude "\^blog\/" "\/home\/runner\/work\/app\/dist\/" \./
  )

  // Explicitly guarantees index.html, .htaccess, and .well-known/assetlinks.json
  assert.match(script, /put -O \. "\/home\/runner\/work\/app\/dist\/index\.html"/)
  assert.match(script, /put -O \. "\/home\/runner\/work\/app\/dist\/\.htaccess"/)
  assert.match(script, /put -O \.well-known "\/home\/runner\/work\/app\/dist\/\.well-known\/assetlinks\.json"/)

  // Step 3: Scoped --transfer-all --delete on jobs and blog
  assert.match(
    script,
    /mirror --reverse --transfer-all --delete --verbose --parallel=3 "\/home\/runner\/work\/app\/dist\/jobs\/" "jobs"/
  )

  // Step 4: Prunes stale old-hash files from assets/ after index.html is updated
  assert.match(
    script,
    /mirror --reverse --delete --ignore-time --verbose --parallel=3 "\/home\/runner\/work\/app\/dist\/assets\/" "assets"/
  )
})

test('generateLftpScript supports Hostinger SFTP mode on port 65002', () => {
  const script = generateLftpScript({
    host: '89.116.133.19',
    port: 65002,
    protocol: 'sftp',
    sslMode: 'sftp',
    user: 'u123456789',
    password: 'secret',
    remoteDir: 'domains/castallioone.com/public_html',
    localDir: '/dist',
    existingLocalManagedDirs: ['assets', 'jobs'],
    hasHtaccess: false,
    hasAssetlinks: false,
  })

  assert.match(script, /set sftp:auto-confirm yes/)
  assert.match(script, /"sftp:\/\/89\.116\.133\.19:65002"/)
  assert.match(script, /cd "domains\/castallioone\.com\/public_html"/)
})
