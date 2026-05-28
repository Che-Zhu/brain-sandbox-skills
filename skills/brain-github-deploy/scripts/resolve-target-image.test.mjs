#!/usr/bin/env node

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  deriveTargetImage,
  normalizePackageName,
  parseGithubRepo,
} from './resolve-target-image.mjs'

describe('resolve-target-image', () => {
  it('parses GitHub repository inputs without changing source ownership', () => {
    assert.deepEqual(parseGithubRepo('labring/ShipRepo'), {
      owner: 'labring',
      repo: 'ShipRepo',
      fullName: 'labring/ShipRepo',
      githubUrl: 'https://github.com/labring/ShipRepo',
    })

    assert.deepEqual(parseGithubRepo('https://github.com/labring/ShipRepo.git'), {
      owner: 'labring',
      repo: 'ShipRepo',
      fullName: 'labring/ShipRepo',
      githubUrl: 'https://github.com/labring/ShipRepo',
    })
  })

  it('normalizes GHCR package path segments to lowercase safe names', () => {
    assert.equal(normalizePackageName('ShipRepo'), 'shiprepo')
    assert.equal(normalizePackageName('My_App.Service'), 'my_app.service')
    assert.equal(normalizePackageName('---'), 'app')
  })

  it('uses the GITHUB_TOKEN login as the GHCR owner by default', () => {
    assert.equal(
      deriveTargetImage({
        repository: 'labring/ShipRepo',
        tokenLogin: 'BrainDeployBot',
        commitSha: 'abcdef1234567890abcdef1234567890abcdef12',
      }),
      'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
    )
  })

  it('allows an explicit target image override', () => {
    assert.equal(
      deriveTargetImage({
        repository: 'labring/ShipRepo',
        tokenLogin: 'BrainDeployBot',
        commitSha: 'abcdef1234567890abcdef1234567890abcdef12',
        targetImage: 'ghcr.io/custom/published:manual-tag',
      }),
      'ghcr.io/custom/published:manual-tag',
    )
  })
})
