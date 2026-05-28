#!/usr/bin/env node

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildResult } from './write-result.mjs'

const request = {
  version: '1.0',
  generated_at: '2026-05-28T00:01:00.000Z',
  source: {
    type: 'sandbox-context',
    github_url: 'https://github.com/labring/ShipRepo',
    repo: 'labring/ShipRepo',
    branch: 'main',
    ref: 'abcdef1234567890abcdef1234567890abcdef12',
    work_dir: '/tmp/shiprepo',
  },
  mode: 'build-required',
  image: {
    image_ref: null,
    target_image: 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
    visibility: 'public',
    registry_owner: 'braindeploybot',
  },
  build: {
    context_path: '.',
    dockerfile_path: 'Dockerfile',
    build_args: {},
  },
  runtime: {
    port: 3000,
  },
}

describe('write-result', () => {
  it('preserves source repo traceability and records public image visibility', () => {
    const result = buildResult(request, {
      status: 'succeeded',
      namespace: 'sandbox',
      job: 'buildkit',
      pod: 'buildkit-pod',
      'log-file': '/tmp/build.log',
    })

    assert.equal(result.source.repo, 'labring/ShipRepo')
    assert.equal(result.image.image_ref, 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1')
    assert.equal(result.image.visibility, 'public')
  })

  it('rejects build-required requests that do not require public visibility', () => {
    assert.throws(
      () => buildResult({
        ...request,
        image: { ...request.image, visibility: 'private' },
      }, {
        status: 'succeeded',
        namespace: 'sandbox',
        job: 'buildkit',
        pod: 'buildkit-pod',
        'log-file': '/tmp/build.log',
      }),
      /image.visibility must be public/,
    )
  })
})
