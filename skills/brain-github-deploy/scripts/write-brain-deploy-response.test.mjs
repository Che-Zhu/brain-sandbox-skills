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
