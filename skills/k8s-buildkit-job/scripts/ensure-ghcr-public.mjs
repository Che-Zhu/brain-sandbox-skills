#!/usr/bin/env node

function usage() {
  console.error([
    'Usage:',
    '  node ensure-ghcr-public.mjs --image <ghcr.io/owner/package:tag>',
  ].join('\n'))
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (!key.startsWith('--')) {
      throw new Error(`Unexpected argument: ${key}`)
    }
    const value = argv[i + 1]
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${key}`)
    }
    args[key.slice(2)] = value
    i += 1
  }
  return args
}

function requireArg(args, key) {
  if (!args[key]) throw new Error(`Missing required argument --${key}`)
  return args[key]
}

export function parseGhcrImageRef(imageRef) {
  const match = String(imageRef || '').match(/^ghcr\.io\/([a-z0-9_.-]+)\/([a-z0-9_.-]+):([^/\s:]+)$/)
  if (!match) {
    throw new Error(`image must be a tagged lowercase ghcr.io/<owner>/<package>:<tag> reference, got ${imageRef || 'missing'}`)
  }

  return {
    owner: match[1],
    packageName: match[2],
    tag: match[3],
  }
}

function packageUrl({ owner, packageName }) {
  return `https://api.github.com/users/${encodeURIComponent(owner)}/packages/container/${encodeURIComponent(packageName)}`
}

export async function ensureGhcrPackagePublic({ imageRef, fetchImpl = fetch }) {
  const parsed = parseGhcrImageRef(imageRef)
  const response = await fetchImpl(packageUrl(parsed), {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'brain-sandbox-skills-ghcr-visibility',
    },
  })

  if (!response.ok) {
    throw new Error(`GitHub package visibility check failed with status ${response.status}`)
  }

  const body = await response.json()
  const visibility = body.visibility || 'unknown'
  if (visibility !== 'public') {
    throw new Error(`GHCR package ${parsed.owner}/${parsed.packageName} is ${visibility}; GHCR package must be public`)
  }

  return {
    owner: parsed.owner,
    package: parsed.packageName,
    tag: parsed.tag,
    visibility,
  }
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const imageRef = requireArg(args, 'image')
    const result = await ensureGhcrPackagePublic({ imageRef })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } catch (error) {
    usage()
    console.error(`\nError: ${error.message}`)
    process.exit(1)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
}
