#!/usr/bin/env node

import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

const API_VERSION = 'brain.skills.sh/v1alpha1'
const KIND = 'GitHubDeployResponse'
const DEFAULT_AP_COMPOSITION = 'aps-deployment-ingress-go-templating'

function usage() {
  console.error([
    'Usage:',
    '  node write-brain-deploy-response.mjs --analysis <file> --build-result <file> --out <file> [--yaml-out <file>] [--config <file>]',
    '  node write-brain-deploy-response.mjs --status failed --error <message> --out <file> [--message <message>]',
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

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

function nameWithSuffix(base, suffix, fallback = 'app') {
  const cleanSuffix = sanitizeDnsLabel(suffix, 'resource')
  const maxBaseLength = Math.max(1, 63 - cleanSuffix.length - 1)
  const cleanBase = sanitizeDnsLabel(base, fallback)
    .slice(0, maxBaseLength)
    .replace(/-+$/g, '') || fallback
  return `${cleanBase}-${cleanSuffix}`
}

function repoLeaf(analysis) {
  const repoName = analysis.project?.repo_name || 'app'
  return String(repoName).split('/').filter(Boolean).pop() || 'app'
}

function imageFromBuildResult(buildResult) {
  if (buildResult.status !== 'succeeded') return null
  const image = buildResult.image?.image_ref
  if (typeof image !== 'string' || !/^ghcr\.io\/[^\s:]+\/[^\s:]+:[^\s:]+$/.test(image)) {
    throw new Error(`succeeded response requires a tagged ghcr.io image, got ${image || 'missing'}`)
  }
  return image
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

function upsertEnvEntry(env, entry) {
  const index = env.findIndex((candidate) => candidate.name === entry.name)
  if (index >= 0) {
    env[index] = entry
    return
  }
  env.push(entry)
}

function normalizeDbEngine(engine) {
  switch (engine) {
    case 'postgres':
    case 'postgresql':
      return 'postgres'
    case 'mysql':
      return 'mysql'
    case 'mongodb':
    case 'mongo':
      return 'mongodb'
    case 'redis':
      return 'redis'
    default:
      return null
  }
}

function dbSecretName(resource) {
  switch (resource.engine) {
    case 'postgres':
    case 'mysql':
      return `${resource.name}-conn-credential`
    case 'mongodb':
      return `${resource.name}-mongodb-account-root`
    case 'redis':
      return `${resource.name}-redis-account-default`
    default:
      return `${resource.name}-conn-credential`
  }
}

function databaseResources(templates) {
  return templates
    .filter((entry) => entry.kind === 'DB')
    .map((entry) => {
      const engine = normalizeDbEngine(entry.manifest.spec?.engine)
      if (!engine) return null
      const name = entry.manifest.metadata?.name || entry.name
      return {
        id: entry.id,
        name,
        engine,
        secretName: dbSecretName({ engine, name }),
      }
    })
    .filter(Boolean)
}

const GENERIC_DATABASE_URL_ENVS = new Set([
  'DATABASE_URL',
  'DB_URL',
  'DB_CONNECTION_STRING',
  'DATABASE_DSN',
  'DB_DSN',
])

const ENGINE_URL_ENVS = {
  postgres: new Set([
    'POSTGRES_URL',
    'POSTGRES_DATABASE_URL',
    'POSTGRES_PRISMA_URL',
    'POSTGRES_URL_NON_POOLING',
    'POSTGRESQL_URL',
    'POSTGRESQL_DATABASE_URL',
    'PG_URL',
    'PG_DATABASE_URL',
  ]),
  mysql: new Set([
    'MYSQL_URL',
    'MYSQL_DATABASE_URL',
    'MYSQL_CONNECTION_STRING',
  ]),
  mongodb: new Set([
    'MONGODB_URI',
    'MONGODB_URL',
    'MONGO_URI',
    'MONGO_URL',
  ]),
  redis: new Set([
    'REDIS_URL',
    'REDIS_CONNECTION_STRING',
  ]),
}

function engineForEnvName(name, resources) {
  const upperName = String(name || '').toUpperCase()
  for (const [engine, names] of Object.entries(ENGINE_URL_ENVS)) {
    if (names.has(upperName)) return engine
  }

  if (!GENERIC_DATABASE_URL_ENVS.has(upperName)) return null

  const primaryDatabases = resources.filter((resource) => resource.engine !== 'redis')
  return primaryDatabases.length === 1 ? primaryDatabases[0].engine : null
}

function baseDatabaseEnv(resource) {
  const secretName = resource.secretName
  switch (resource.engine) {
    case 'postgres':
      return [
        secretKeyEnv('POSTGRES_HOST', secretName, 'host'),
        secretKeyEnv('POSTGRES_PORT', secretName, 'port'),
        secretKeyEnv('POSTGRES_USERNAME', secretName, 'username'),
        secretKeyEnv('POSTGRES_PASSWORD', secretName, 'password'),
      ]
    case 'mysql':
      return [
        secretKeyEnv('MYSQL_HOST', secretName, 'host'),
        secretKeyEnv('MYSQL_PORT', secretName, 'port'),
        secretKeyEnv('MYSQL_USERNAME', secretName, 'username'),
        secretKeyEnv('MYSQL_PASSWORD', secretName, 'password'),
      ]
    case 'mongodb':
      return [
        { name: 'MONGODB_HOST', value: `${resource.name}-mongodb` },
        { name: 'MONGODB_PORT', value: '27017' },
        secretKeyEnv('MONGODB_USERNAME', secretName, 'username'),
        secretKeyEnv('MONGODB_PASSWORD', secretName, 'password'),
      ]
    case 'redis':
      return [
        { name: 'REDIS_HOST', value: `${resource.name}-redis` },
        { name: 'REDIS_PORT', value: '6379' },
        secretKeyEnv('REDIS_USERNAME', secretName, 'username'),
        secretKeyEnv('REDIS_PASSWORD', secretName, 'password'),
      ]
    default:
      return []
  }
}

function databaseUrlValue(engine) {
  switch (engine) {
    case 'postgres':
      return 'postgresql://$(POSTGRES_USERNAME):$(POSTGRES_PASSWORD)@$(POSTGRES_HOST):$(POSTGRES_PORT)/postgres'
    case 'mysql':
      return 'mysql://$(MYSQL_USERNAME):$(MYSQL_PASSWORD)@$(MYSQL_HOST):$(MYSQL_PORT)/mysql'
    case 'mongodb':
      return 'mongodb://$(MONGODB_USERNAME):$(MONGODB_PASSWORD)@$(MONGODB_HOST):$(MONGODB_PORT)'
    case 'redis':
      return 'redis://:$(REDIS_PASSWORD)@$(REDIS_HOST):$(REDIS_PORT)'
    default:
      return null
  }
}

function deriveDatabaseEnv(analysis, config, templates) {
  const env = []
  const envOverrides = config.env_overrides || {}
  const resources = databaseResources(templates)

  for (const [name, meta] of Object.entries(analysis.env_vars || {})) {
    if (meta.category !== 'required') continue
    if (Object.prototype.hasOwnProperty.call(envOverrides, name)) continue

    const engine = engineForEnvName(name, resources)
    if (!engine) continue

    const resource = resources.find((entry) => entry.engine === engine)
    const value = databaseUrlValue(engine)
    if (!resource || !value) continue

    for (const entry of baseDatabaseEnv(resource)) {
      upsertEnvEntry(env, entry)
    }
    upsertEnvEntry(env, { name, value })
  }

  return env
}

function deriveEnv(analysis, config, providedEnv = []) {
  const env = []
  const envOverrides = config.env_overrides || {}
  const missing = []

  for (const entry of providedEnv) {
    if (Object.prototype.hasOwnProperty.call(envOverrides, entry.name)) {
      upsertEnvEntry(env, { name: entry.name, value: normalizeEnvValue(envOverrides[entry.name]) })
      continue
    }

    upsertEnvEntry(env, entry)
  }

  for (const [name, meta] of Object.entries(analysis.env_vars || {})) {
    if (Object.prototype.hasOwnProperty.call(envOverrides, name)) {
      upsertEnvEntry(env, { name, value: normalizeEnvValue(envOverrides[name]) })
      continue
    }

    if (env.some((entry) => entry.name === name)) {
      continue
    }

    if (Object.prototype.hasOwnProperty.call(meta, 'default')) {
      upsertEnvEntry(env, { name, value: normalizeEnvValue(meta.default) })
      continue
    }

    if (meta.category === 'required') {
      missing.push({
        name,
        templateId: 'ap:web',
        reason: 'Required runtime environment value was detected but no value was provided',
        required: true,
        secret: /TOKEN|KEY|SECRET|PASSWORD|DATABASE_URL|DSN|URL/.test(name),
      })
    }
  }

  for (const [name, value] of Object.entries(envOverrides)) {
    if (!env.some((entry) => entry.name === name)) {
      upsertEnvEntry(env, { name, value: normalizeEnvValue(value) })
    }
  }

  return {
    env,
    unresolvedInputs: missing,
  }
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

function templateFromManifest({ id, role, action = 'apply', dependsOn = [], manifest, template }) {
  const metadata = manifest.metadata || {}
  const entry = {
    id,
    role,
    apiVersion: manifest.apiVersion,
    kind: manifest.kind,
    name: metadata.name,
    namespace: metadata.namespace,
    action,
    dependsOn,
    manifest,
  }

  if (template) {
    entry.template = template
  }

  return entry
}

function normalizeTemplate(rawTemplate) {
  if (!isPlainObject(rawTemplate)) {
    throw new Error('brain.templates entries must be objects')
  }
  if (!isPlainObject(rawTemplate.manifest)) {
    throw new Error(`Template ${rawTemplate.id || '<unknown>'} must include a manifest object`)
  }

  const manifest = rawTemplate.manifest
  const id = rawTemplate.id || `${String(manifest.kind || 'resource').toLowerCase()}:${manifest.metadata?.name || 'main'}`
  const role = rawTemplate.role || roleForKind(manifest.kind)
  return templateFromManifest({
    id,
    role,
    action: rawTemplate.action || 'apply',
    dependsOn: rawTemplate.dependsOn || [],
    manifest,
    template: rawTemplate.template || manifest.spec?.template,
  })
}

const MANAGED_DATABASES = {
  postgres: {
    id: 'db:postgres',
    engine: 'postgresql',
    suffix: 'postgres',
    composition: 'dbs-postgresql-kubeblocks-go-templating',
  },
  mysql: {
    id: 'db:mysql',
    engine: 'mysql',
    suffix: 'mysql',
    composition: 'dbs-mysql-kubeblocks-go-templating',
  },
  mongodb: {
    id: 'db:mongodb',
    engine: 'mongodb',
    suffix: 'mongodb',
    composition: 'dbs-mongodb-kubeblocks-go-templating',
  },
  redis: {
    id: 'db:redis',
    engine: 'redis',
    suffix: 'redis',
    composition: 'dbs-redis-kubeblocks-go-templating',
  },
}

function autoDatabaseTemplates(analysis, config, existingTemplates) {
  const existingDbKinds = new Set(
    existingTemplates
      .filter((entry) => entry.kind === 'DB')
      .map((entry) => entry.manifest.spec?.engine),
  )
  const existingIds = new Set(existingTemplates.map((entry) => entry.id))
  const brain = config.brain || {}
  const appName = sanitizeDnsLabel(brain.name || repoLeaf(analysis))
  const namespace = brain.namespace ? sanitizeDnsLabel(brain.namespace, 'default') : 'default'
  const projectName = brain.project_name ? sanitizeDnsLabel(brain.project_name, '') : null
  const region = typeof brain.region === 'string' && brain.region.trim() ? brain.region.trim() : null
  const templates = []

  for (const database of analysis.databases || []) {
    const db = MANAGED_DATABASES[database]
    if (!db) continue
    if (existingIds.has(db.id) || existingDbKinds.has(db.engine)) continue

    const manifest = {
      apiVersion: 'example.crossplane.io/v1',
      kind: 'DB',
      metadata: {
        name: `${appName}-${db.suffix}`,
        namespace,
      },
      spec: {
        crossplane: {
          compositionRef: {
            name: db.composition,
          },
        },
        engine: db.engine,
        quota: 'xs',
        replicas: 1,
        terminationPolicy: 'Delete',
      },
    }

    if (region) {
      manifest.metadata.labels = { region }
    }

    if (projectName) {
      manifest.spec.projectName = projectName
    }

    templates.push(templateFromManifest({
      id: db.id,
      role: 'database',
      action: 'apply',
      dependsOn: [],
      manifest,
    }))
  }

  return templates
}

function shouldCreateObjectStorage(analysis, config, existingTemplates) {
  const objectStorage = config.brain?.object_storage || {}
  if (objectStorage.enabled === false) return false

  const detected = new Set(analysis.object_storage || [])
  const explicitlyEnabled = objectStorage.enabled === true
  const alreadyProvided = existingTemplates.some((entry) => (
    entry.id === 'object-storage:main' ||
    entry.role === 'object-storage' ||
    entry.kind === 'ObjectStorageBucket'
  ))

  return !alreadyProvided && (explicitlyEnabled || detected.has('s3'))
}

function autoObjectStorageTemplates(analysis, config, existingTemplates) {
  if (!shouldCreateObjectStorage(analysis, config, existingTemplates)) {
    return { templates: [], bindings: [] }
  }

  const brain = config.brain || {}
  const objectStorage = brain.object_storage || {}
  const appName = sanitizeDnsLabel(brain.name || repoLeaf(analysis))
  const namespace = brain.namespace ? sanitizeDnsLabel(brain.namespace, 'default') : 'default'
  const bucketName = objectStorage.bucket_name
    ? sanitizeDnsLabel(objectStorage.bucket_name)
    : nameWithSuffix(appName, 'bucket')
  const policy = objectStorage.policy || 'private'

  const manifest = {
    apiVersion: 'objectstorage.sealos.io/v1',
    kind: 'ObjectStorageBucket',
    metadata: {
      name: bucketName,
      namespace,
    },
    spec: {
      policy,
    },
  }

  return {
    templates: [
      templateFromManifest({
        id: 'object-storage:main',
        role: 'object-storage',
        action: 'apply',
        dependsOn: [],
        manifest,
      }),
    ],
    bindings: [
      {
        from: 'ap:web',
        to: 'object-storage:main',
        type: 'env',
        env: ['S3_ENDPOINT', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET'],
        description: 'S3-compatible bucket credentials are provided by the object storage secret after apply',
      },
    ],
  }
}

function roleForKind(kind) {
  switch (kind) {
    case 'AP':
      return 'application'
    case 'DB':
      return 'database'
    case 'Project':
      return 'project'
    case 'DE':
      return 'dev-environment'
    case 'EntryPoint':
      return 'entrypoint'
    case 'Task':
      return 'task'
    case 'Notif':
      return 'notification'
    case 'ObjectStorageBucket':
      return 'object-storage'
    case 'Secret':
      return 'secret'
    case 'ConfigMap':
      return 'config'
    default:
      return 'other'
  }
}

function buildAppTemplate(analysis, buildResult, config, dependencyTemplates) {
  const brain = config.brain || {}
  const image = imageFromBuildResult(buildResult)
  if (!image) return null

  const name = sanitizeDnsLabel(brain.name || repoLeaf(analysis))
  const namespace = brain.namespace ? sanitizeDnsLabel(brain.namespace, 'default') : 'default'
  const projectName = brain.project_name ? sanitizeDnsLabel(brain.project_name, '') : null
  const region = typeof brain.region === 'string' && brain.region.trim() ? brain.region.trim() : null
  const port = Number(brain.port || config.port || analysis.port)

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`AP manifest requires a valid port, got ${port || 'missing'}`)
  }

  const publicAccess = brain.public_access !== false && Boolean(region)
  const platformAddressId = brain.platform_address_id || `pa_${sha(`${name}:${port}:${image}`, 12)}`

  const dependencyIds = dependencyTemplates.map((entry) => entry.id)
  const databaseEnv = deriveDatabaseEnv(analysis, config, dependencyTemplates)
  const { env, unresolvedInputs } = deriveEnv(analysis, config, databaseEnv)

  const manifest = {
    apiVersion: 'example.crossplane.io/v1',
    kind: 'AP',
    metadata: {
      name,
      namespace,
    },
    spec: {
      crossplane: {
        compositionRef: {
          name: DEFAULT_AP_COMPOSITION,
        },
      },
      name,
      input: {
        image,
        imagePullPolicy: brain.image_pull_policy || 'Always',
        network: {
          privatePort: port,
        },
        probes: brain.probes || defaultProbes(port),
      },
      resource: {
        replicaStrategy: {
          type: 'fixed',
          fixed: {
            replicas: Number(brain.replicas || 1),
          },
        },
        requests: {
          cpu: brain.resources?.requests?.cpu || '200m',
          memory: brain.resources?.requests?.memory || '204Mi',
        },
        limits: {
          cpu: brain.resources?.limits?.cpu || '2000m',
          memory: brain.resources?.limits?.memory || '2048Mi',
        },
      },
    },
  }

  if (region) {
    manifest.metadata.labels = { region }
  }

  if (projectName) {
    manifest.spec.projectName = projectName
  }

  if (publicAccess) {
    manifest.spec.input.network.platformAddresses = [{ id: platformAddressId, port }]
  }

  if (env.length > 0) {
    manifest.spec.input.env = env
  }

  return {
    template: templateFromManifest({
      id: 'ap:web',
      role: 'application',
      action: 'apply',
      dependsOn: dependencyIds,
      manifest,
    }),
    unresolvedInputs,
  }
}

function sourceFrom(analysis, buildResult) {
  return {
    repository: buildResult.source?.github_url || analysis.project?.github_url || null,
    branch: buildResult.source?.branch || analysis.project?.branch || null,
    commit: buildResult.source?.ref || null,
  }
}

function modeFor(status, unresolvedInputs) {
  if (status === 'failed') return 'build_failed'
  return unresolvedInputs.length > 0 ? 'needs_input' : 'deployable'
}

export function buildGitHubDeployResponse(analysis, buildResult, config = {}) {
  const status = buildResult.status === 'succeeded' ? 'succeeded' : 'failed'
  const extraTemplates = (config.brain?.templates || []).map(normalizeTemplate)
  const generatedDbTemplates = autoDatabaseTemplates(analysis, config, extraTemplates)
  const generatedObjectStorage = autoObjectStorageTemplates(analysis, config, [
    ...extraTemplates,
    ...generatedDbTemplates,
  ])
  const dependencyTemplates = [
    ...extraTemplates,
    ...generatedDbTemplates,
    ...generatedObjectStorage.templates,
  ]
  const appResult = buildAppTemplate(analysis, buildResult, config, dependencyTemplates)
  const templates = appResult?.template ? [...dependencyTemplates, appResult.template] : dependencyTemplates
  const unresolvedInputs = [
    ...(appResult?.unresolvedInputs || []),
    ...(config.brain?.unresolved_inputs || []),
  ]
  const mode = modeFor(status, unresolvedInputs)
  const image = status === 'succeeded' ? imageFromBuildResult(buildResult) : null

  return {
    apiVersion: API_VERSION,
    kind: KIND,
    status,
    mode,
    message: status === 'succeeded'
      ? 'Image built and Brain templates generated'
      : 'Deployment image was not pushed to GHCR',
    error: status === 'succeeded'
      ? null
      : (buildResult.error?.message || 'Build did not succeed'),
    source: sourceFrom(analysis, buildResult),
    image: {
      ref: image,
      digest: status === 'succeeded' ? (buildResult.image?.digest || null) : null,
    },
    templates,
    applyOrder: templates.map((entry) => entry.id),
    bindings: [
      ...generatedObjectStorage.bindings,
      ...(config.brain?.bindings || []),
    ],
    unresolvedInputs,
    warnings: config.brain?.warnings || [],
  }
}

function quoteYamlString(value) {
  const s = String(value)
  if (
    /^[A-Za-z0-9_.:/@+-]+$/.test(s) &&
    !['true', 'false', 'null'].includes(s) &&
    !/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(s)
  ) {
    return s
  }
  return JSON.stringify(s)
}

function scalarToYaml(value) {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return quoteYamlString(value)
}

function yamlValue(value, indent = 0) {
  const pad = ' '.repeat(indent)
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return value.map((item) => {
      if (isPlainObject(item) || Array.isArray(item)) {
        const rendered = yamlValue(item, indent + 2)
        return `${pad}- ${rendered.trimStart()}`
      }
      return `${pad}- ${scalarToYaml(item)}`
    }).join('\n')
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) return '{}'
    return entries.map(([key, child]) => {
      if (isPlainObject(child) || Array.isArray(child)) {
        return `${pad}${key}:\n${yamlValue(child, indent + 2)}`
      }
      return `${pad}${key}: ${scalarToYaml(child)}`
    }).join('\n')
  }
  return scalarToYaml(value)
}

export function renderTemplatesYaml(templates) {
  return `${templates.map((entry) => yamlValue(entry.manifest, 0)).join('\n---\n')}\n`
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

export function main() {
  try {
    const args = parseArgs(process.argv.slice(2))
    const outFile = requireArg(args, 'out')
    let response

    if (args['build-result']) {
      response = buildGitHubDeployResponse(
        readJson(requireArg(args, 'analysis')),
        readJson(args['build-result']),
        readOptionalJson(args.config),
      )
    } else if (args.status === 'failed') {
      requireArg(args, 'error')
      response = {
        apiVersion: API_VERSION,
        kind: KIND,
        status: 'failed',
        mode: 'build_failed',
        message: args.message || 'Deployment image was not pushed to GHCR',
        error: args.error,
        source: { repository: null, branch: null, commit: null },
        image: { ref: null, digest: null },
        templates: [],
        applyOrder: [],
        bindings: [],
        unresolvedInputs: [],
        warnings: [],
      }
    } else {
      throw new Error('Missing --build-result; use --status failed --error <message> for pre-build failures')
    }

    const json = `${JSON.stringify(response, null, 2)}\n`
    writeFile(outFile, json)

    if (args['yaml-out']) {
      writeFile(args['yaml-out'], renderTemplatesYaml(response.templates))
    }

    process.stdout.write(json)
  } catch (error) {
    usage()
    console.error(`\nError: ${error.message}`)
    process.exit(1)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
}
