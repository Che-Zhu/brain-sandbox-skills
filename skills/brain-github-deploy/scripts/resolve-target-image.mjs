#!/usr/bin/env node

function usage() {
  console.error([
    'Usage:',
    '  node resolve-target-image.mjs --repository <owner/repo|github-url> --token-login <login> --commit-sha <sha> [--target-image <image>]',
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

export function parseGithubRepo(repository) {
  const value = String(repository || '').trim().replace(/\.git$/, '')
  const shorthand = value.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
  const https = value.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
  const ssh = value.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
  const match = shorthand || https || ssh

  if (!match) {
    throw new Error(`Repository must be a GitHub owner/repo, HTTPS URL, or SSH URL, got ${repository}`)
  }

  const owner = match[1]
  const repo = match[2]
  return {
    owner,
    repo,
    fullName: `${owner}/${repo}`,
    githubUrl: `https://github.com/${owner}/${repo}`,
  }
}

export function normalizePackageName(value, fallback = 'app') {
  const normalized = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')

  return normalized || fallback
}

function assertTaggedGhcrImage(image) {
  if (!/^ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+:[A-Za-z0-9_.-]+$/.test(image)) {
    throw new Error(`target image must be a tagged ghcr.io/<owner>/<package>:<tag> reference, got ${image}`)
  }
}

export function deriveTargetImage({ repository, tokenLogin, commitSha, targetImage = null }) {
  if (targetImage) {
    assertTaggedGhcrImage(targetImage)
    return targetImage
  }

  const parsed = parseGithubRepo(repository)
  const owner = normalizePackageName(tokenLogin)
  const repo = normalizePackageName(parsed.repo)
  const shortSha = String(commitSha || '').slice(0, 7)

  if (!/^[a-f0-9]{40}$/i.test(String(commitSha || ''))) {
    throw new Error(`commitSha must be a 40-character commit SHA, got ${commitSha || 'missing'}`)
  }

  const image = `ghcr.io/${owner}/${repo}:prepare-${shortSha}`
  assertTaggedGhcrImage(image)
  return image
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const repository = requireArg(args, 'repository')
    const tokenLogin = requireArg(args, 'token-login')
    const commitSha = requireArg(args, 'commit-sha')
    const parsed = parseGithubRepo(repository)
    const targetImage = deriveTargetImage({
      repository,
      tokenLogin,
      commitSha,
      targetImage: args['target-image'] || null,
    })

    process.stdout.write(`${JSON.stringify({
      source: parsed,
      registry: {
        owner: targetImage.split('/')[1],
        package: targetImage.split('/')[2].split(':')[0],
      },
      target_image: targetImage,
    }, null, 2)}\n`)
  } catch (error) {
    usage()
    console.error(`\nError: ${error.message}`)
    process.exit(1)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
}
