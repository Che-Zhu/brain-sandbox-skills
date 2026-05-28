#!/usr/bin/env node

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ensureGhcrPackagePublic,
  parseGhcrImageRef,
} from './ensure-ghcr-public.mjs'

describe('ensure-ghcr-public', () => {
  it('parses a tagged GHCR image into package coordinates', () => {
    assert.deepEqual(parseGhcrImageRef('ghcr.io/braindeploybot/shiprepo:prepare-abcdef1'), {
      owner: 'braindeploybot',
      packageName: 'shiprepo',
      tag: 'prepare-abcdef1',
    })
  })

  it('passes when GitHub publicly reports the container package is public', async () => {
    const calls = []
    const result = await ensureGhcrPackagePublic({
      imageRef: 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return {
          ok: true,
          status: 200,
          json: async () => ({ visibility: 'public' }),
        }
      },
    })

    assert.equal(result.visibility, 'public')
    assert.equal(calls.length, 1)
    assert.equal(
      calls[0].url,
      'https://api.github.com/users/braindeploybot/packages/container/shiprepo',
    )
    assert.equal(Object.hasOwn(calls[0].options.headers, 'Authorization'), false)
  })

  it('fails when the package is not public', async () => {
    await assert.rejects(
      ensureGhcrPackagePublic({
        imageRef: 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ visibility: 'private' }),
        }),
      }),
      /is private; GHCR package must be public/,
    )
  })

  it('fails when the package is not visible through the public endpoint', async () => {
    await assert.rejects(
      ensureGhcrPackagePublic({
        imageRef: 'ghcr.io/braindeploybot/shiprepo:prepare-abcdef1',
        fetchImpl: async () => ({
          ok: false,
          status: 404,
          json: async () => ({}),
        }),
      }),
      /visibility check failed with status 404/,
    )
  })
})
