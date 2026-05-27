#!/usr/bin/env node

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  buildBrainApManifest,
  deriveBrainApOptions,
} from './write-brain-crossplane-ap.mjs'

const analysis = {
  generated_at: '2026-05-26T00:00:00.000Z',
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
  databases: [],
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
  generated_at: '2026-05-26T00:01:00.000Z',
  status: 'succeeded',
  mode: 'build-required',
  image: {
    image_ref: 'ghcr.io/example/my-app:prepare-abcdef1',
    digest: null,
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

describe('write-brain-crossplane-ap', () => {
  it('derives a Brain AP manifest from analysis and BuildKit result', () => {
    const options = deriveBrainApOptions(analysis, buildResult, {
      brain: {
        namespace: 'ns-admin',
        project_name: 'demo-project',
        region: 'example.com',
        public_access: true,
        replicas: 2,
      },
    })

    assert.equal(options.name, 'my-app')
    assert.equal(options.namespace, 'ns-admin')
    assert.equal(options.projectName, 'demo-project')
    assert.equal(options.region, 'example.com')
    assert.equal(options.image, 'ghcr.io/example/my-app:prepare-abcdef1')
    assert.equal(options.port, 3000)
    assert.equal(options.platformAddresses[0].id.startsWith('pa_'), true)

    const yaml = buildBrainApManifest(options)

    assert.match(yaml, /apiVersion: example\.crossplane\.io\/v1/)
    assert.match(yaml, /kind: AP/)
    assert.match(yaml, /name: aps-deployment-ingress-go-templating/)
    assert.match(yaml, /image: ghcr\.io\/example\/my-app:prepare-abcdef1/)
    assert.match(yaml, /privatePort: 3000/)
    assert.match(yaml, /region: example\.com/)
    assert.match(yaml, /projectName: demo-project/)
    assert.match(yaml, /replicas: 2/)
    assert.doesNotMatch(yaml, /kind: Template/)
    assert.doesNotMatch(yaml, /app\.sealos\.io\/v1/)
  })

  it('fails when required environment variables have no configured value', () => {
    const withRequiredEnv = {
      ...analysis,
      env_vars: {
        DATABASE_URL: { category: 'required' },
      },
    }

    assert.throws(
      () => deriveBrainApOptions(withRequiredEnv, buildResult, {}),
      /Missing required env values: DATABASE_URL/,
    )
  })

  it('quotes string-like scalar fields that Brain AP schema requires as strings', () => {
    const options = deriveBrainApOptions(analysis, buildResult, {
      env_overrides: {
        MAX_WORKERS: 4,
        FEATURE_ENABLED: true,
      },
      brain: {
        resources: {
          requests: { cpu: '1', memory: '512Mi' },
          limits: { cpu: '2', memory: '1Gi' },
        },
      },
    })

    const yaml = buildBrainApManifest(options)

    assert.match(yaml, /name: FEATURE_ENABLED\n        value: "true"/)
    assert.match(yaml, /name: MAX_WORKERS\n        value: "4"/)
    assert.match(yaml, /requests:\n      cpu: "1"\n      memory: "512Mi"/)
    assert.match(yaml, /limits:\n      cpu: "2"\n      memory: "1Gi"/)
  })
})
