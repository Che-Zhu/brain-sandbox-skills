#!/usr/bin/env node

import fs from 'fs'
import path from 'path'

function usage() {
  console.error([
    'Usage:',
    '  node write-deployment-output.mjs --build-result <file> --out <file> [--message <message>] [--error <message>]',
    '  node write-deployment-output.mjs --status failed --error <message> --out <file> [--message <message>]',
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

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'))
}

function resolveFailureMessage(buildResult, fallback) {
  if (fallback) return fallback
  const phase = buildResult.error?.phase
  const message = buildResult.error?.message
  if (phase && message) return `${phase}: ${message}`
  if (message) return message
  return `Build did not succeed; status=${buildResult.status || 'unknown'}`
}

function deploymentOutput(buildResult, args) {
  const imageRef = buildResult.image?.image_ref || null

  if (buildResult.status === 'succeeded') {
    if (buildResult.mode !== 'build-required') {
      throw new Error(`succeeded output requires build-result mode=build-required, got ${buildResult.mode || 'unknown'}`)
    }
    if (!imageRef) {
      throw new Error('build-result image.image_ref is required for succeeded output')
    }
    if (!imageRef.startsWith('ghcr.io/') || !imageRef.includes(':')) {
      throw new Error(`succeeded output requires a tagged ghcr.io image, got ${imageRef}`)
    }

    return {
      status: 'succeeded',
      image: imageRef,
      message: 'Deployment image pushed to GHCR',
      error: null,
    }
  }

  return {
    status: 'failed',
    image: null,
    message: args.message || 'Deployment image was not pushed to GHCR',
    error: resolveFailureMessage(buildResult, args.error),
  }
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const outFile = requireArg(args, 'out')
    let output

    if (args['build-result']) {
      output = deploymentOutput(readJson(args['build-result']), args)
    } else if (args.status === 'failed') {
      requireArg(args, 'error')
      output = {
        status: 'failed',
        image: null,
        message: args.message || 'Deployment image was not pushed to GHCR',
        error: args.error,
      }
    } else {
      throw new Error('Missing --build-result; use --status failed --error <message> for pre-build failures')
    }

    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    fs.writeFileSync(outFile, `${JSON.stringify(output)}\n`)
    process.stdout.write(`${JSON.stringify(output)}\n`)
  } catch (error) {
    usage()
    console.error(`\nError: ${error.message}`)
    process.exit(1)
  }
}

main()
