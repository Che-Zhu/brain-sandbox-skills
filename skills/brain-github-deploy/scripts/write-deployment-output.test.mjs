#!/usr/bin/env node

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateArtifactData } from './artifact-validator.mjs'
import { renderTemplatesYaml } from './write-brain-deploy-response.mjs'

const scriptPath = fileURLToPath(new URL('./write-deployment-output.mjs', import.meta.url))

const analysis = {
  generated_at: '2026-05-28T00:00:00.000Z',
  project: {
    github_url: 'https://github.com/labring/ShipRepo',
    work_dir: '/tmp/shiprepo',
    repo_name: 'labring/ShipRepo',
    branch: 'main',
  },
  score: {
    total: 7,
    verdict: 'Good',
    dimensions: {
      statelessness: 2,
      config: 1,
      scalability: 1,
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
  env_vars: {},
  has_dockerfile: true,
  complexity_tier: 'L2',
  image_ref: null,
}

const buildResult = {
  version: '1.0',
  generated_at: '2026-05-28T00:01:00.000Z',
  status: 'succeeded',
  mode: 'build-required',
  image: {
    image_ref: 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
    digest: null,
    visibility: 'public',
  },
  source: {
    github_url: 'https://github.com/labring/ShipRepo',
    repo: 'labring/ShipRepo',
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

describe('write-deployment-output', () => {
  it('CLI writes the fixed response and rendered templates YAML', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-deployment-output-'))
    const analysisFile = path.join(dir, 'analysis.json')
    const buildResultFile = path.join(dir, 'build-result.json')
    const outFile = path.join(dir, 'deployment-output.json')
    const yamlFile = path.join(dir, 'resources.yaml')

    fs.writeFileSync(analysisFile, JSON.stringify(analysis))
    fs.writeFileSync(buildResultFile, JSON.stringify(buildResult))

    const result = spawnSync(process.execPath, [
      scriptPath,
      '--analysis', analysisFile,
      '--build-result', buildResultFile,
      '--out', outFile,
      '--yaml-out', yamlFile,
    ], { encoding: 'utf-8' })

    assert.equal(result.status, 0, result.stderr)
    const output = JSON.parse(fs.readFileSync(outFile, 'utf-8'))
    assert.equal(output.kind, 'GitHubDeployResponse')
    assert.equal(output.status, 'succeeded')
    assert.equal(output.image.ref, 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1')
    assert.equal(output.error, null)
    assert.equal(output.yaml, undefined)
    assert.deepEqual(fs.readFileSync(yamlFile, 'utf-8'), renderTemplatesYaml(output.templates))

    const validation = validateArtifactData('deployment-output', output)
    assert.equal(validation.valid, true, JSON.stringify(validation.errors, null, 2))
  })

  it('CLI writes the fixed failed response shape for pre-build failures', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-deployment-output-'))
    const outFile = path.join(dir, 'deployment-output.json')

    const result = spawnSync(process.execPath, [
      scriptPath,
      '--status', 'failed',
      '--error', 'missing required input: repository',
      '--out', outFile,
    ], { encoding: 'utf-8' })

    assert.equal(result.status, 0, result.stderr)
    const output = JSON.parse(fs.readFileSync(outFile, 'utf-8'))
    assert.equal(output.status, 'failed')
    assert.equal(output.mode, 'build_failed')
    assert.deepEqual(output.image, { ref: null, digest: null })
    assert.equal(output.yaml, undefined)
    assert.equal(output.error, 'missing required input: repository')

    const validation = validateArtifactData('deployment-output', output)
    assert.equal(validation.valid, true, JSON.stringify(validation.errors, null, 2))
  })
})
