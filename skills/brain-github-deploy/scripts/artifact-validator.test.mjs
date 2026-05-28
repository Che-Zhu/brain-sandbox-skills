#!/usr/bin/env node

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { validateArtifactData } from './artifact-validator.mjs'

const validOutput = {
  apiVersion: 'brain.skills.sh/v1alpha1',
  kind: 'GitHubDeployResponse',
  status: 'succeeded',
  mode: 'deployable',
  message: 'Deployment image pushed to GHCR',
  error: null,
  source: {
    repository: 'https://github.com/labring/ShipRepo',
    branch: 'main',
    commit: 'abcdef1234567890abcdef1234567890abcdef12',
  },
  image: {
    ref: 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
    digest: null,
  },
  templates: [
    {
      id: 'db:main',
      role: 'database',
      apiVersion: 'example.crossplane.io/v1',
      kind: 'DB',
      name: 'shiprepo-db',
      namespace: 'apps',
      action: 'apply',
      dependsOn: [],
      manifest: {
        apiVersion: 'example.crossplane.io/v1',
        kind: 'DB',
        metadata: {
          name: 'shiprepo-db',
          namespace: 'apps',
        },
      },
    },
    {
      id: 'ap:web',
      role: 'application',
      apiVersion: 'example.crossplane.io/v1',
      kind: 'AP',
      name: 'shiprepo',
      namespace: 'apps',
      action: 'apply',
      dependsOn: ['db:main'],
      manifest: {
        apiVersion: 'example.crossplane.io/v1',
        kind: 'AP',
        metadata: {
          name: 'shiprepo',
          namespace: 'apps',
        },
        spec: {
          input: {
            image: 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
          },
        },
      },
    },
  ],
  applyOrder: ['db:main', 'ap:web'],
  bindings: [],
  unresolvedInputs: [],
  warnings: [],
}

describe('artifact-validator deployment-output', () => {
  it('accepts succeeded output with Brain Crossplane templates', () => {
    const result = validateArtifactData('deployment-output', validOutput)

    assert.equal(result.valid, true)
  })

  it('rejects legacy top-level YAML fields', () => {
    const result = validateArtifactData('deployment-output', {
      ...validOutput,
      yaml: 'apiVersion: example.crossplane.io/v1\nkind: AP\n',
    })

    assert.equal(result.valid, false)
    assert.match(
      result.errors.map((error) => error.message).join('\n'),
      /is not allowed/,
    )
  })

  it('rejects succeeded output whose templates have no AP claim', () => {
    const result = validateArtifactData('deployment-output', {
      ...validOutput,
      templates: validOutput.templates.filter((entry) => entry.kind !== 'AP'),
      applyOrder: ['db:main'],
    })

    assert.equal(result.valid, false)
    assert.match(
      result.errors.map((error) => error.message).join('\n'),
      /must include an example.crossplane.io\/v1 AP template/,
    )
  })

  it('rejects succeeded output whose AP template lacks the deployment image', () => {
    const result = validateArtifactData('deployment-output', {
      ...validOutput,
      templates: validOutput.templates.map((entry) => (
        entry.kind === 'AP'
          ? {
            ...entry,
            manifest: {
              ...entry.manifest,
              spec: {
                input: {
                  image: 'ghcr.io/braindeploybot/shiprepo:wrong',
                },
              },
            },
          }
          : entry
      )),
    })

    assert.equal(result.valid, false)
    assert.match(
      result.errors.map((error) => error.message).join('\n'),
      /must include the deployment image in an AP spec.input.image field/,
    )
  })
})
