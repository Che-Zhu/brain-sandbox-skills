#!/usr/bin/env node

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { scoreProject } from './score-model.mjs'

describe('score-model object storage detection', () => {
  it('reports S3-compatible object storage dependencies', () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-score-model-'))
    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({
      scripts: {
        start: 'next start',
        build: 'next build',
      },
      dependencies: {
        next: '15.0.0',
        '@aws-sdk/client-s3': '3.0.0',
      },
    }))

    const result = scoreProject(repoDir)

    assert.deepEqual(result.signals.object_storage, ['s3'])
  })
})
