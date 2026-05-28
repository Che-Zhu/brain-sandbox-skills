#!/usr/bin/env node

import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

const DEFAULT_COMPOSITION = 'aps-deployment-ingress-go-templating'
const MANAGED_DB_CONFIG = {
  postgres: {
    engine: 'postgresql',
    suffix: 'postgresql',
    composition: 'dbs-postgresql-kubeblocks-go-templating',
    secretName: (name) => `${name}-conn-credential`,
  },
  mysql: {
    engine: 'mysql',
    suffix: 'mysql',
    composition: 'dbs-mysql-kubeblocks-go-templating',
    secretName: (name) => `${name}-conn-credential`,
  },
  mongodb: {
    engine: 'mongodb',
    suffix: 'mongodb',
    composition: 'dbs-mongodb-kubeblocks-go-templating',
    secretName: (name) => `${name}-mongodb-account-root`,
  },
  redis: {
    engine: 'redis',
    suffix: 'redis',
    composition: 'dbs-redis-kubeblocks-go-templating',
    secretName: (name) => `${name}-redis-account-default`,
  },
}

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

function nameWithSuffix(base, suffix) {
  const reserved = suffix.length + 1
  const trimmedBase = sanitizeDnsLabel(base).slice(0, Math.max(1, 63 - reserved)).replace(/-+$/g, '')
  return sanitizeDnsLabel(`${trimmedBase}-${suffix}`)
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

function secretKeyEnv(name, secretName, key) {
  return {
    name,
    valueFrom: {
      secretKeyRef: {
        name: secretName,
        key,
      },
    },
  }
}

function databaseEnvEntries(database, includeDatabaseUrl) {
  const secretName = database.secretName
  switch (database.engine) {
    case 'postgresql': {
      const entries = [
        secretKeyEnv('POSTGRES_HOST', secretName, 'host'),
        secretKeyEnv('POSTGRES_PORT', secretName, 'port'),
        secretKeyEnv('POSTGRES_USERNAME', secretName, 'username'),
        secretKeyEnv('POSTGRES_PASSWORD', secretName, 'password'),
      ]
      if (includeDatabaseUrl) {
        entries.push({
          name: 'DATABASE_URL',
          value: 'postgresql://$(POSTGRES_USERNAME):$(POSTGRES_PASSWORD)@$(POSTGRES_HOST):$(POSTGRES_PORT)/postgres',
        })
      }
      return entries
    }
    case 'mysql': {
      const entries = [
        secretKeyEnv('MYSQL_HOST', secretName, 'host'),
        secretKeyEnv('MYSQL_PORT', secretName, 'port'),
        secretKeyEnv('MYSQL_USERNAME', secretName, 'username'),
        secretKeyEnv('MYSQL_PASSWORD', secretName, 'password'),
      ]
      if (includeDatabaseUrl) {
        entries.push({
          name: 'DATABASE_URL',
          value: 'mysql://$(MYSQL_USERNAME):$(MYSQL_PASSWORD)@$(MYSQL_HOST):$(MYSQL_PORT)/mysql',
        })
      }
      return entries
    }
    case 'mongodb': {
      const entries = [
        { name: 'MONGODB_HOST', value: `${database.name}-mongodb` },
        { name: 'MONGODB_PORT', value: '27017' },
        secretKeyEnv('MONGODB_USERNAME', secretName, 'username'),
        secretKeyEnv('MONGODB_PASSWORD', secretName, 'password'),
        { name: 'MONGODB_URI', value: 'mongodb://$(MONGODB_USERNAME):$(MONGODB_PASSWORD)@$(MONGODB_HOST):$(MONGODB_PORT)' },
      ]
      if (includeDatabaseUrl) {
        entries.push({
          name: 'DATABASE_URL',
          value: 'mongodb://$(MONGODB_USERNAME):$(MONGODB_PASSWORD)@$(MONGODB_HOST):$(MONGODB_PORT)',
        })
      }
      return entries
    }
    case 'redis':
      return [
        { name: 'REDIS_HOST', value: `${database.name}-redis` },
        { name: 'REDIS_PORT', value: '6379' },
        secretKeyEnv('REDIS_USERNAME', secretName, 'username'),
        secretKeyEnv('REDIS_PASSWORD', secretName, 'password'),
        { name: 'REDIS_URL', value: 'redis://:$(REDIS_PASSWORD)@$(REDIS_HOST):$(REDIS_PORT)' },
      ]
    default:
      return []
  }
}

function deriveManagedDatabases(analysis, context) {
  const databases = []
  const seen = new Set()

  for (const detected of analysis.databases || []) {
    const dbConfig = MANAGED_DB_CONFIG[detected]
    if (!dbConfig || seen.has(dbConfig.engine)) continue
    seen.add(dbConfig.engine)

    const name = nameWithSuffix(context.name, dbConfig.suffix)
    databases.push({
      name,
      namespace: context.namespace,
      projectName: context.projectName,
      engine: dbConfig.engine,
      composition: dbConfig.composition,
      quota: 'xs',
      replicas: 1,
      exposeNodePort: false,
      secretName: dbConfig.secretName(name),
    })
  }

  const primary = databases.find((database) => database.engine !== 'redis') || null
  return databases.map((database) => ({
    ...database,
    env: databaseEnvEntries(database, primary?.name === database.name),
  }))
}

function deriveEnv(analysis, config, providedEnv = []) {
  const env = []
  const envOverrides = config.env_overrides || {}
  const missing = []

  function upsertEnv(entry) {
    const index = env.findIndex((candidate) => candidate.name === entry.name)
    if (index >= 0) {
      env[index] = entry
      return
    }
    env.push(entry)
  }

  for (const entry of providedEnv) {
    if (!Object.prototype.hasOwnProperty.call(envOverrides, entry.name)) {
      upsertEnv(entry)
    }
  }

  for (const [name, meta] of Object.entries(analysis.env_vars || {})) {
    if (Object.prototype.hasOwnProperty.call(envOverrides, name)) {
      upsertEnv({ name, value: normalizeEnvValue(envOverrides[name]) })
      continue
    }

    if (env.some((entry) => entry.name === name)) {
      continue
    }

    if (Object.prototype.hasOwnProperty.call(meta, 'default')) {
      upsertEnv({ name, value: normalizeEnvValue(meta.default) })
      continue
    }

    if (meta.category === 'required') {
      missing.push(name)
    }
  }

  for (const [name, value] of Object.entries(envOverrides)) {
    if (!env.some((entry) => entry.name === name)) {
      upsertEnv({ name, value: normalizeEnvValue(value) })
    }
  }

  if (missing.length > 0) {
    throw new Error(`Missing required env values: ${missing.join(', ')}`)
  }

  return env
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
    throw new Error(`Brain Crossplane bundle requires succeeded build-result, got ${buildResult.status || 'unknown'}`)
  }
  if (buildResult.mode !== 'build-required') {
    throw new Error(`Brain Crossplane bundle requires build-result mode=build-required, got ${buildResult.mode || 'unknown'}`)
  }
  const image = buildResult.image?.image_ref
  if (typeof image !== 'string' || !/^ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+:[^\s:]+$/.test(image)) {
    throw new Error(`Brain Crossplane bundle requires a tagged lowercase ghcr.io image, got ${image || 'missing'}`)
  }
  if (buildResult.image?.visibility !== 'public') {
    throw new Error('Brain Crossplane bundle requires a public GHCR image')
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
    throw new Error(`Brain Crossplane bundle requires a valid AP port, got ${port || 'missing'}`)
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
  const databases = deriveManagedDatabases(analysis, { name, namespace, projectName })

  return {
    name,
    namespace,
    projectName,
    region,
    image,
    port,
    imagePullPolicy: brain.image_pull_policy || 'Always',
    platformAddresses: publicAccess ? [{ id: platformAddressId, port }] : [],
    env: deriveEnv(analysis, config, databases.flatMap((database) => database.env)),
    probes: brain.probes || defaultProbes(port),
    replicas,
    databases,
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

export function buildBrainDbManifest(database) {
  const lines = [
    'apiVersion: example.crossplane.io/v1',
    'kind: DB',
    'metadata:',
    `  name: ${quoteYaml(database.name)}`,
  ]

  if (database.namespace) {
    lines.push(`  namespace: ${quoteYaml(database.namespace)}`)
  }

  lines.push(
    'spec:',
    '  crossplane:',
    '    compositionRef:',
    `      name: ${quoteYaml(database.composition)}`,
    `  engine: ${quoteYaml(database.engine)}`,
    `  quota: ${quoteYaml(database.quota)}`,
    `  replicas: ${database.replicas}`,
    `  exposeNodePort: ${database.exposeNodePort ? 'true' : 'false'}`,
  )

  if (database.projectName) {
    lines.push(`  projectName: ${quoteYaml(database.projectName)}`)
  }

  return lines.join('\n')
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
      lines.push(`      - name: ${quoteYaml(entry.name)}`)
      if (entry.valueFrom) {
        lines.push(
          '        valueFrom:',
          indentedYamlObject(entry.valueFrom, 10),
        )
      } else {
        lines.push(`        value: ${quoteYamlString(entry.value)}`)
      }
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

export function buildBrainCrossplaneBundle(options) {
  const docs = [
    ...(options.databases || []).map((database) => buildBrainDbManifest(database)),
    buildBrainApManifest(options),
  ]

  return `${docs.map((doc) => doc.trimEnd()).join('\n---\n')}\n`
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const analysisFile = requireArg(args, 'analysis')
    const buildResultFile = requireArg(args, 'build-result')
    const outFile = requireArg(args, 'out')
    const config = readOptionalJson(args.config)
    const manifest = buildBrainCrossplaneBundle(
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
