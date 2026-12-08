#!/usr/bin/env node
/**
 * Android Digital Asset Links Verification & Generator Helper
 * -----------------------------------------------------------
 * Never invents SHA-256 fingerprints.
 * Validates `public/.well-known/assetlinks.json` for `com.castallioone.app` and
 * honestly reports configuration status when the Play App Signing fingerprint is missing.
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '../..')

const SHA256_REGEX = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/

export function checkAssetLinksStatus(
  filePath = path.join(rootDir, 'public', '.well-known', 'assetlinks.json')
) {
  if (!fs.existsSync(filePath)) {
    return {
      configured: false,
      status: 'missing_file',
      packageName: 'com.castallioone.app',
      validFingerprints: [],
      missingItems: ['public/.well-known/assetlinks.json', 'ANDROID_PLAY_SIGNING_SHA256'],
    }
  }

  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (err) {
    return {
      configured: false,
      status: 'invalid_json',
      error: err.message,
      packageName: 'com.castallioone.app',
      validFingerprints: [],
    }
  }

  const entry = Array.isArray(parsed)
    ? parsed.find((item) => item?.target?.package_name === 'com.castallioone.app')
    : null

  if (!entry) {
    return {
      configured: false,
      status: 'missing_package_entry',
      packageName: 'com.castallioone.app',
      validFingerprints: [],
    }
  }

  const fps = Array.isArray(entry.target?.sha256_cert_fingerprints)
    ? entry.target.sha256_cert_fingerprints
    : []
  const validFingerprints = fps.filter((fp) => SHA256_REGEX.test(String(fp)))
  const hasPlaceholder = fps.some((fp) => String(fp).includes('REPLACE_WITH'))

  if (validFingerprints.length === 0 || hasPlaceholder) {
    return {
      configured: false,
      status: 'waiting_for_play_signing_fingerprint',
      packageName: 'com.castallioone.app',
      validFingerprints,
      missingItems: [
        'Actual Google Play App Signing SHA-256 certificate fingerprint (Play Console > Setup > App signing)',
      ],
    }
  }

  return {
    configured: true,
    status: 'ready_for_domain_verification',
    packageName: 'com.castallioone.app',
    validFingerprints,
    missingItems: [],
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const status = checkAssetLinksStatus()
  console.log(JSON.stringify(status, null, 2))
}
