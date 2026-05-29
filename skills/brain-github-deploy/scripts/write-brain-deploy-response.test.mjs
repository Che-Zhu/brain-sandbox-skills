#!/usr/bin/env node

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { validateArtifactData } from './artifact-validator.mjs'
import {
  buildGitHubDeployResponse,
  renderTemplatesYaml,
} from './write-brain-deploy-response.mjs'

const analysis = {
  generated_at: '2026-05-27T00:00:00.000Z',
  project: {
    github_url: 'https://github.com/example/my-app',
    work_dir: '/tmp/my-app',
    repo_name: 'example/my-app',
    branch: 'main',
  },
  score: {
    total: 8,
    verdict: 'Good',
    dimensions: {
      statelessness: 2,
      config: 1,
      scalability: 2,
      startup: 1,
      observability: 1,
      boundaries: 1,
    },
  },
  language: 'node',
  all_languages: ['node'],
  framework: 'nextjs',
  package_manager: 'pnpm',
  port: 3000,
  databases: ['postgres'],
  object_storage: [],
  runtime_version: { node: '20', source: 'package.json' },
  env_vars: {
    NODE_ENV: { category: 'auto', default: 'production' },
  },
  has_dockerfile: true,
  complexity_tier: 'L2',
  image_ref: null,
}

const buildResult = {
  version: '1.0',
  generated_at: '2026-05-27T00:01:00.000Z',
  status: 'succeeded',
  mode: 'build-required',
  image: {
    image_ref: 'ghcr.io/example/my-app:prepare-abcdef1',
    digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  },
  source: {
    github_url: 'https://github.com/example/my-app',
    repo: 'example/my-app',
    branch: 'main',
    ref: 'abcdef1234567890abcdef1234567890abcdef12',
    context_path: '.',
    dockerfile_path: 'Dockerfile',
  },
  kubernetes: {
    namespace: 'sandbox',
    job: 'buildkit',
    pod: 'buildkit-pod',
  },
  logs: {
    local_file: '/tmp/build.log',
  },
}

const dbTemplate = {
  id: 'db:main',
  role: 'database',
  action: 'apply',
  manifest: {
    apiVersion: 'example.crossplane.io/v1',
    kind: 'DB',
    metadata: {
      name: 'my-app-postgresql',
      namespace: 'apps',
      labels: {
        region: 'example.com',
      },
    },
    spec: {
      crossplane: {
        compositionRef: {
          name: 'dbs-postgresql-kubeblocks-go-templating',
        },
      },
      engine: 'postgresql',
      quota: 'xs',
      replicas: 1,
      terminationPolicy: 'Delete',
      projectName: 'demo-project',
    },
  },
}

describe('write-brain-deploy-response', () => {
  it('builds a fixed API response with Crossplane AP and DB templates', () => {
    const response = buildGitHubDeployResponse(analysis, buildResult, {
      brain: {
        namespace: 'apps',
        project_name: 'demo-project',
        region: 'example.com',
        templates: [dbTemplate],
        bindings: [
          {
            from: 'ap:web',
            to: 'db:main',
            type: 'env',
            env: ['DATABASE_URL'],
          },
        ],
      },
    })

    assert.equal(response.apiVersion, 'brain.skills.sh/v1alpha1')
    assert.equal(response.kind, 'GitHubDeployResponse')
    assert.equal(response.status, 'succeeded')
    assert.equal(response.mode, 'deployable')
    assert.equal(response.image.ref, 'ghcr.io/example/my-app:prepare-abcdef1')
    assert.deepEqual(response.applyOrder, ['db:main', 'ap:web'])

    const appTemplate = response.templates.find((entry) => entry.id === 'ap:web')
    assert.ok(appTemplate)
    assert.equal(appTemplate.kind, 'AP')
    assert.deepEqual(appTemplate.dependsOn, ['db:main'])
    assert.equal(appTemplate.manifest.apiVersion, 'example.crossplane.io/v1')
    assert.equal(appTemplate.manifest.kind, 'AP')
    assert.equal(appTemplate.manifest.metadata.name, 'my-app')
    assert.equal(appTemplate.manifest.metadata.namespace, 'apps')
    assert.equal(appTemplate.manifest.metadata.labels.region, 'example.com')
    assert.equal(
      appTemplate.manifest.spec.crossplane.compositionRef.name,
      'aps-deployment-ingress-go-templating',
    )
    assert.equal(appTemplate.manifest.spec.input.image, 'ghcr.io/example/my-app:prepare-abcdef1')
    assert.equal(appTemplate.manifest.spec.input.network.privatePort, 3000)
    assert.equal(appTemplate.manifest.spec.resource.replicaStrategy.type, 'fixed')
    assert.equal(appTemplate.manifest.spec.resource.replicaStrategy.fixed.replicas, 1)
    assert.equal(appTemplate.manifest.id, undefined)
    assert.equal(appTemplate.manifest.dependsOn, undefined)

    assert.equal(response.bindings[0].from, 'ap:web')
    assert.equal(response.bindings[0].to, 'db:main')

    const validation = validateArtifactData('deployment-output', response)
    assert.equal(validation.valid, true, JSON.stringify(validation.errors, null, 2))
  })

  it('renders template manifests as multi-document Crossplane YAML', () => {
    const response = buildGitHubDeployResponse(analysis, buildResult, {
      brain: {
        namespace: 'apps',
        region: 'example.com',
        templates: [dbTemplate],
      },
    })

    const yaml = renderTemplatesYaml(response.templates)

    assert.match(yaml, /^apiVersion: example\.crossplane\.io\/v1$/m)
    assert.match(yaml, /^kind: DB$/m)
    assert.match(yaml, /^kind: AP$/m)
    assert.match(yaml, /^---$/m)
    assert.doesNotMatch(yaml, /^kind: Template$/m)
    assert.doesNotMatch(yaml, /app\.sealos\.io\/v1/)
  })

  it('auto-generates Brain DB templates for detected managed databases', () => {
    const response = buildGitHubDeployResponse(analysis, buildResult, {
      brain: {
        namespace: 'apps',
        project_name: 'demo-project',
        region: 'example.com',
      },
    })

    const db = response.templates.find((entry) => entry.id === 'db:postgres')
    const app = response.templates.find((entry) => entry.id === 'ap:web')

    assert.ok(db)
    assert.equal(db.role, 'database')
    assert.equal(db.kind, 'DB')
    assert.equal(db.name, 'my-app-postgres')
    assert.equal(db.manifest.spec.engine, 'postgresql')
    assert.equal(
      db.manifest.spec.crossplane.compositionRef.name,
      'dbs-postgresql-kubeblocks-go-templating',
    )
    assert.equal(db.manifest.spec.projectName, 'demo-project')
    assert.deepEqual(app.dependsOn, ['db:postgres'])
    assert.deepEqual(response.applyOrder, ['db:postgres', 'ap:web'])
  })

  it('satisfies required Postgres URL env vars from the generated DB claim', () => {
    const response = buildGitHubDeployResponse({
      ...analysis,
      env_vars: {
        POSTGRES_PRISMA_URL: { category: 'required' },
        AUTH_SECRET: { category: 'required' },
      },
    }, buildResult, {
      brain: {
        namespace: 'apps',
        project_name: 'demo-project',
      },
    })

    const app = response.templates.find((entry) => entry.id === 'ap:web')
    const env = app.manifest.spec.input.env

    assert.equal(response.mode, 'needs_input')
    assert.deepEqual(response.unresolvedInputs.map((entry) => entry.name), ['AUTH_SECRET'])
    assert.deepEqual(env.find((entry) => entry.name === 'POSTGRES_HOST'), {
      name: 'POSTGRES_HOST',
      valueFrom: {
        secretKeyRef: {
          name: 'my-app-postgres-conn-credential',
          key: 'host',
        },
      },
    })
    assert.deepEqual(env.find((entry) => entry.name === 'POSTGRES_PRISMA_URL'), {
      name: 'POSTGRES_PRISMA_URL',
      value: 'postgresql://$(POSTGRES_USERNAME):$(POSTGRES_PASSWORD)@$(POSTGRES_HOST):$(POSTGRES_PORT)/postgres',
    })
    assert.ok(
      env.findIndex((entry) => entry.name === 'POSTGRES_PASSWORD') <
        env.findIndex((entry) => entry.name === 'POSTGRES_PRISMA_URL'),
    )
  })

  it('satisfies required Redis and Postgres env vars from matching DB claims', () => {
    const response = buildGitHubDeployResponse({
      ...analysis,
      databases: ['postgres', 'redis'],
      env_vars: {
        DATABASE_URL: { category: 'required' },
        REDIS_URL: { category: 'required' },
      },
    }, buildResult, {
      brain: {
        namespace: 'apps',
      },
    })

    const app = response.templates.find((entry) => entry.id === 'ap:web')
    const env = app.manifest.spec.input.env

    assert.equal(response.mode, 'deployable')
    assert.deepEqual(response.unresolvedInputs, [])
    assert.deepEqual(env.find((entry) => entry.name === 'DATABASE_URL'), {
      name: 'DATABASE_URL',
      value: 'postgresql://$(POSTGRES_USERNAME):$(POSTGRES_PASSWORD)@$(POSTGRES_HOST):$(POSTGRES_PORT)/postgres',
    })
    assert.deepEqual(env.find((entry) => entry.name === 'REDIS_URL'), {
      name: 'REDIS_URL',
      value: 'redis://:$(REDIS_PASSWORD)@$(REDIS_HOST):$(REDIS_PORT)',
    })
    assert.ok(
      env.findIndex((entry) => entry.name === 'POSTGRES_PASSWORD') <
        env.findIndex((entry) => entry.name === 'DATABASE_URL'),
    )
    assert.ok(
      env.findIndex((entry) => entry.name === 'REDIS_PASSWORD') <
        env.findIndex((entry) => entry.name === 'REDIS_URL'),
    )
  })

  it('keeps ambiguous generic database URLs unresolved when multiple primary databases exist', () => {
    const response = buildGitHubDeployResponse({
      ...analysis,
      databases: ['postgres', 'mysql'],
      env_vars: {
        DB_URL: { category: 'required' },
      },
    }, buildResult, {
      brain: {
        namespace: 'apps',
      },
    })

    const app = response.templates.find((entry) => entry.id === 'ap:web')
    const envNames = app.manifest.spec.input.env?.map((entry) => entry.name) || []

    assert.equal(response.mode, 'needs_input')
    assert.deepEqual(response.unresolvedInputs.map((entry) => entry.name), ['DB_URL'])
    assert.equal(envNames.includes('DB_URL'), false)
  })

  it('lets env_overrides replace generated database URL env vars', () => {
    const response = buildGitHubDeployResponse({
      ...analysis,
      env_vars: {
        POSTGRES_PRISMA_URL: { category: 'required' },
      },
    }, buildResult, {
      env_overrides: {
        POSTGRES_PRISMA_URL: 'postgres://manual.example/db',
      },
      brain: {
        namespace: 'apps',
      },
    })

    const app = response.templates.find((entry) => entry.id === 'ap:web')
    const env = app.manifest.spec.input.env

    assert.equal(response.mode, 'deployable')
    assert.deepEqual(response.unresolvedInputs, [])
    assert.deepEqual(env.find((entry) => entry.name === 'POSTGRES_PRISMA_URL'), {
      name: 'POSTGRES_PRISMA_URL',
      value: 'postgres://manual.example/db',
    })
  })

  it('keeps overridden database component env vars before generated URL env vars', () => {
    const response = buildGitHubDeployResponse({
      ...analysis,
      env_vars: {
        POSTGRES_PRISMA_URL: { category: 'required' },
      },
    }, buildResult, {
      env_overrides: {
        POSTGRES_HOST: 'manual-postgres.internal',
      },
      brain: {
        namespace: 'apps',
      },
    })

    const app = response.templates.find((entry) => entry.id === 'ap:web')
    const env = app.manifest.spec.input.env

    assert.deepEqual(env.find((entry) => entry.name === 'POSTGRES_HOST'), {
      name: 'POSTGRES_HOST',
      value: 'manual-postgres.internal',
    })
    assert.ok(
      env.findIndex((entry) => entry.name === 'POSTGRES_HOST') <
        env.findIndex((entry) => entry.name === 'POSTGRES_PRISMA_URL'),
    )
  })

  it('auto-generates an object storage template for detected S3-compatible storage', () => {
    const response = buildGitHubDeployResponse({
      ...analysis,
      databases: [],
      object_storage: ['s3'],
    }, buildResult, {
      brain: {
        namespace: 'apps',
        project_name: 'demo-project',
      },
    })

    const storage = response.templates.find((entry) => entry.id === 'object-storage:main')
    const app = response.templates.find((entry) => entry.id === 'ap:web')

    assert.ok(storage)
    assert.equal(storage.role, 'object-storage')
    assert.equal(storage.apiVersion, 'objectstorage.sealos.io/v1')
    assert.equal(storage.kind, 'ObjectStorageBucket')
    assert.equal(storage.name, 'my-app-bucket')
    assert.equal(storage.namespace, 'apps')
    assert.equal(storage.manifest.spec.policy, 'private')
    assert.deepEqual(app.dependsOn, ['object-storage:main'])
    assert.deepEqual(response.applyOrder, ['object-storage:main', 'ap:web'])
    assert.ok(response.bindings.some((entry) => (
      entry.from === 'ap:web' &&
      entry.to === 'object-storage:main' &&
      entry.type === 'env' &&
      entry.env.includes('S3_ENDPOINT')
    )))

    const validation = validateArtifactData('deployment-output', response)
    assert.equal(validation.valid, true, JSON.stringify(validation.errors, null, 2))
  })

  it('renders boolean manifest fields as YAML booleans', () => {
    const yaml = renderTemplatesYaml([
      {
        manifest: {
          apiVersion: 'example.crossplane.io/v1',
          kind: 'Project',
          metadata: {
            name: 'demo-project',
            namespace: 'apps',
          },
          spec: {
            public: false,
          },
        },
      },
    ])

    assert.match(yaml, /^  public: false$/m)
    assert.doesNotMatch(yaml, /^  public: "false"$/m)
  })

  it('quotes number-like string manifest fields in YAML', () => {
    const yaml = renderTemplatesYaml([
      {
        manifest: {
          apiVersion: 'example.crossplane.io/v1',
          kind: 'AP',
          metadata: {
            name: 'demo-app',
            namespace: 'apps',
          },
          spec: {
            input: {
              env: [
                { name: 'MAX_WORKERS', value: '4' },
              ],
            },
          },
        },
      },
    ])

    assert.match(yaml, /^        value: "4"$/m)
  })

  it('rejects templates whose envelope does not match the Crossplane manifest', () => {
    const response = buildGitHubDeployResponse(analysis, buildResult, {
      brain: {
        namespace: 'apps',
      },
    })

    response.templates.find((entry) => entry.id === 'ap:web').kind = 'DB'

    const validation = validateArtifactData('deployment-output', response)

    assert.equal(validation.valid, false)
    assert.match(
      validation.errors.map((entry) => entry.message).join('\n'),
      /must match manifest.kind/,
    )
  })
})
