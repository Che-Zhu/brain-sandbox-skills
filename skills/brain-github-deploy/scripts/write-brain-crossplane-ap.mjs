#!/usr/bin/env node

import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

const DEFAULT_COMPOSITION = 'aps-deployment-ingress-go-templating'

function usage() {
  console.error([
    'Usage:',
    '  node write-brain-crossplane-ap.mjs --analysis <file> --build-result <file> --out <file> [--config <file>]',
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

function readOptionalJson(file) {
  if (!file || !fs.existsSync(file)) return {}
  return readJson(file)
}

function sha(value, length = 10) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, length)
}

function sanitizeDnsLabel(value, fallback = 'app') {
  const sanitized = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')

  const label = sanitized || fallback
  return label.slice(0, 63).replace(/-+$/g, '') || fallback
}

function repoNameFromAnalysis(analysis) {
  const repoName = analysis.project?.repo_name || 'app'
  return String(repoName).split('/').filter(Boolean).pop() || repoName
}

function quoteYaml(value) {
  const s = String(value)
  if (/^[A-Za-z0-9_.:/@+-]+$/.test(s) && !['true', 'false', 'null'].includes(s)) {
    return s
  }
  return JSON.stringify(s)
}

function quoteYamlString(value) {
  return JSON.stringify(String(value))
}

function indentedYamlObject(value, indent = 0) {
  const pad = ' '.repeat(indent)
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return value.map((item) => {
      if (item !== null && typeof item === 'object') {
        return `${pad}- ${indentedYamlObject(item, indent + 2).trimStart()}`
      }
      return `${pad}- ${quoteYaml(item)}`
    }).join('\n')
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
    if (entries.length === 0) return '{}'
    return entries.map(([key, child]) => {
      if (child !== null && typeof child === 'object') {
        const rendered = indentedYamlObject(child, indent + 2)
        return `${pad}${key}:\n${rendered}`
      }
      return `${pad}${key}: ${quoteYaml(child)}`
    }).join('\n')
  }
  return quoteYaml(value)
}

function normalizeEnvValue(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function deriveEnv(analysis, config) {
  const env = []
  const envOverrides = config.env_overrides || {}
  const missing = []

  for (const [name, meta] of Object.entries(analysis.env_vars || {})) {
    if (Object.prototype.hasOwnProperty.call(envOverrides, name)) {
      env.push({ name, value: normalizeEnvValue(envOverrides[name]) })
      continue
    }

    if (Object.prototype.hasOwnProperty.call(meta, 'default')) {
      env.push({ name, value: normalizeEnvValue(meta.default) })
      continue
    }

    if (meta.category === 'required') {
      missing.push(name)
    }
  }

  for (const [name, value] of Object.entries(envOverrides)) {
    if (!env.some((entry) => entry.name === name)) {
      env.push({ name, value: normalizeEnvValue(value) })
    }
  }

  if (missing.length > 0) {
    throw new Error(`Missing required env values: ${missing.join(', ')}`)
  }

  return env.sort((a, b) => a.name.localeCompare(b.name))
}

function defaultProbes(port) {
  return {
    startup: {
      httpGet: { path: '/', port },
      failureThreshold: 30,
    },
    liveness: {
      httpGet: { path: '/', port },
      initialDelaySeconds: 15,
      failureThreshold: 3,
    },
    readiness: {
      httpGet: { path: '/', port },
      initialDelaySeconds: 5,
      failureThreshold: 3,
    },
  }
}

function requireSucceededBuild(buildResult) {
  if (buildResult.status !== 'succeeded') {
    throw new Error(`Brain AP manifest requires succeeded build-result, got ${buildResult.status || 'unknown'}`)
  }
  if (buildResult.mode !== 'build-required') {
    throw new Error(`Brain AP manifest requires build-result mode=build-required, got ${buildResult.mode || 'unknown'}`)
  }
  const image = buildResult.image?.image_ref
  if (typeof image !== 'string' || !/^ghcr\.io\/[^\s:]+\/[^\s:]+:[^\s:]+$/.test(image)) {
    throw new Error(`Brain AP manifest requires a tagged ghcr.io image, got ${image || 'missing'}`)
  }
  return image
}

export function deriveBrainApOptions(analysis, buildResult, config = {}) {
  const brain = config.brain || {}
  const image = requireSucceededBuild(buildResult)
  const repoLeaf = repoNameFromAnalysis(analysis)
  const name = sanitizeDnsLabel(brain.name || repoLeaf)
  const namespace = brain.namespace ? sanitizeDnsLabel(brain.namespace, 'default') : null
  const projectName = brain.project_name ? sanitizeDnsLabel(brain.project_name, '') : null
  const region = typeof brain.region === 'string' && brain.region.trim() ? brain.region.trim() : null
  const port = Number(brain.port || config.port || analysis.port)

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Brain AP manifest requires a valid port, got ${port || 'missing'}`)
  }

  const publicAccess = brain.public_access !== false && Boolean(region)
  const platformAddressId = brain.platform_address_id || `pa_${sha(`${name}:${port}:${image}`, 12)}`

  if (!/^pa_[a-z0-9]{6,32}$/.test(platformAddressId)) {
    throw new Error(`brain.platform_address_id must match ^pa_[a-z0-9]{6,32}$, got ${platformAddressId}`)
  }

  const replicas = Number(brain.replicas || 1)
  if (!Number.isInteger(replicas) || replicas < 1 || replicas > 20) {
    throw new Error(`brain.replicas must be an integer from 1 to 20, got ${brain.replicas}`)
  }

  const resources = brain.resources || {}

  return {
    name,
    namespace,
    projectName,
    region,
    image,
    port,
    imagePullPolicy: brain.image_pull_policy || 'Always',
    platformAddresses: publicAccess ? [{ id: platformAddressId, port }] : [],
    env: deriveEnv(analysis, config),
    probes: brain.probes || defaultProbes(port),
    replicas,
    requests: {
      cpu: resources.requests?.cpu || '200m',
      memory: resources.requests?.memory || '204Mi',
    },
    limits: {
      cpu: resources.limits?.cpu || '2000m',
      memory: resources.limits?.memory || '2048Mi',
    },
  }
}

export function buildBrainApManifest(options) {
  const lines = [
    'apiVersion: example.crossplane.io/v1',
    'kind: AP',
    'metadata:',
    `  name: ${quoteYaml(options.name)}`,
  ]

  if (options.namespace) {
    lines.push(`  namespace: ${quoteYaml(options.namespace)}`)
  }

  if (options.region) {
    lines.push(
      '  labels:',
      `    region: ${quoteYaml(options.region)}`,
    )
  }

  lines.push(
    'spec:',
    '  crossplane:',
    '    compositionRef:',
    `      name: ${DEFAULT_COMPOSITION}`,
    `  name: ${quoteYaml(options.name)}`,
  )

  if (options.projectName) {
    lines.push(`  projectName: ${quoteYaml(options.projectName)}`)
  }

  lines.push(
    '  input:',
    `    image: ${quoteYaml(options.image)}`,
    `    imagePullPolicy: ${quoteYaml(options.imagePullPolicy)}`,
    '    network:',
    `      privatePort: ${options.port}`,
  )

  if (options.platformAddresses.length > 0) {
    lines.push('      platformAddresses:')
    for (const entry of options.platformAddresses) {
      lines.push(
        `        - id: ${quoteYaml(entry.id)}`,
        `          port: ${entry.port}`,
      )
    }
  }

  if (options.env.length > 0) {
    lines.push('    env:')
    for (const entry of options.env) {
      lines.push(
        `      - name: ${quoteYaml(entry.name)}`,
        `        value: ${quoteYamlString(entry.value)}`,
      )
    }
  }

  lines.push(
    '    probes:',
    indentedYamlObject(options.probes, 6),
    '  resource:',
    '    replicaStrategy:',
    '      type: fixed',
    '      fixed:',
    `        replicas: ${options.replicas}`,
    '    requests:',
    `      cpu: ${quoteYamlString(options.requests.cpu)}`,
    `      memory: ${quoteYamlString(options.requests.memory)}`,
    '    limits:',
    `      cpu: ${quoteYamlString(options.limits.cpu)}`,
    `      memory: ${quoteYamlString(options.limits.memory)}`,
    '',
  )

  return `${lines.join('\n')}`
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const analysisFile = requireArg(args, 'analysis')
    const buildResultFile = requireArg(args, 'build-result')
    const outFile = requireArg(args, 'out')
    const config = readOptionalJson(args.config)
    const manifest = buildBrainApManifest(
      deriveBrainApOptions(readJson(analysisFile), readJson(buildResultFile), config),
    )

    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    fs.writeFileSync(outFile, manifest)
    process.stdout.write(manifest)
  } catch (error) {
    usage()
    console.error(`\nError: ${error.message}`)
    process.exit(1)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
}
