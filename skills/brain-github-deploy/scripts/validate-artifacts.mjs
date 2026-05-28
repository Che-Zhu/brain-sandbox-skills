#!/usr/bin/env node

import fs from 'fs'
import path from 'path'
import {
  inferArtifactKind,
  validateArtifactFile,
} from './artifact-validator.mjs'

const REQUIRED_JSON_ARTIFACTS = [
  'analysis.json',
  'build-request.json',
  'build-result.json',
  'deployment-output.json',
  'delivery-manifest.json',
]

const REQUIRED_FILE_ARTIFACTS = [
  path.join('crossplane', 'resources.yaml'),
]

function collectProjectArtifacts(workDir) {
  const sealosDir = path.join(workDir, '.sealos')
  const candidates = [
    path.join(sealosDir, 'config.json'),
    path.join(sealosDir, 'analysis.json'),
    path.join(sealosDir, 'build-request.json'),
    path.join(sealosDir, 'build-result.json'),
    path.join(sealosDir, 'deployment-output.json'),
    path.join(sealosDir, 'delivery-manifest.json'),
  ]

  return candidates
    .filter((candidate) => fs.existsSync(candidate))
    .map((candidate) => ({
      file: candidate,
      kind: inferArtifactKind(candidate),
    }))
    .filter((entry) => entry.kind)
}

function missingRequiredArtifacts(workDir) {
  const sealosDir = path.join(workDir, '.sealos')
  const missingJson = REQUIRED_JSON_ARTIFACTS
    .map((fileName) => path.join(sealosDir, fileName))
    .filter((candidate) => !fs.existsSync(candidate))
    .map((candidate) => ({
      file: candidate,
      kind: inferArtifactKind(candidate),
      valid: false,
      errors: [{ path: '$', message: 'required artifact is missing' }],
    }))

  const missingFiles = REQUIRED_FILE_ARTIFACTS
    .map((fileName) => path.join(sealosDir, fileName))
    .filter((candidate) => !fs.existsSync(candidate))
    .map((candidate) => ({
      file: candidate,
      kind: 'file',
      valid: false,
      errors: [{ path: '$', message: 'required artifact is missing' }],
    }))

  return [...missingJson, ...missingFiles]
}

function validateBrainApManifest(workDir) {
  const file = path.join(workDir, '.sealos', 'crossplane', 'resources.yaml')
  if (!fs.existsSync(file)) return []

  const raw = fs.readFileSync(file, 'utf-8')
  const errors = []
  const docs = parseYamlDocumentKinds(raw)
  const apDocs = docs.filter((doc) => doc.apiVersion === 'example.crossplane.io/v1' && doc.kind === 'AP')

  for (const [pattern, message] of [
    [/^apiVersion:\s*example\.crossplane\.io\/v1$/m, 'must use apiVersion example.crossplane.io/v1'],
    [/^kind:\s*AP$/m, 'must contain a kind AP resource'],
    [/^\s+name:\s*aps-deployment-ingress-go-templating$/m, 'must select aps-deployment-ingress-go-templating for the application AP'],
    [/^\s+image:\s*ghcr\.io\/[^\s:]+\/[^\s:]+:[^\s:]+$/m, 'must set application AP spec.input.image to a tagged ghcr.io image'],
    [/^\s+privatePort:\s*([1-9][0-9]{0,4})$/m, 'must set application AP spec.input.network.privatePort'],
  ]) {
    if (!pattern.test(raw)) {
      errors.push({ path: '$', message })
    }
  }

  if (/^kind:\s*Template$/m.test(raw) || /app\.sealos\.io\/v1/.test(raw)) {
    errors.push({ path: '$', message: 'must not emit legacy Sealos Template resources' })
  }

  return [{
    file,
    kind: 'brain-resources',
    valid: errors.length === 0,
    errors,
  }]
}

function printAndExit(result, code) {
  console.log(JSON.stringify(result, null, 2))
  process.exit(code)
}

const args = process.argv.slice(2)

if (args.length === 0) {
  printAndExit({
    valid: false,
    error: 'Usage: node validate-artifacts.mjs <file> | <kind> <file> | --dir <work-dir>',
  }, 1)
}

if (args[0] === '--dir') {
  const workDir = args[1]
  if (!workDir) {
    printAndExit({ valid: false, error: 'Missing work directory after --dir' }, 1)
  }

  const resolvedWorkDir = path.resolve(workDir)
  const results = collectProjectArtifacts(resolvedWorkDir).map(({ kind, file }) => ({
    file,
    ...validateArtifactFile(kind, file),
  }))
  const missing = missingRequiredArtifacts(resolvedWorkDir)
  const brainCrossplaneResults = validateBrainCrossplaneBundle(resolvedWorkDir)
  const allResults = [...results, ...missing, ...brainCrossplaneResults]

  printAndExit({
    valid: allResults.every((entry) => entry.valid),
    results: allResults,
  }, allResults.every((entry) => entry.valid) ? 0 : 1)
}

let kind
let filePath

if (args.length === 1) {
  filePath = path.resolve(args[0])
  kind = inferArtifactKind(filePath)
  if (!kind) {
    printAndExit({
      valid: false,
      error: `Could not infer artifact kind from filename: ${path.basename(filePath)}`,
    }, 1)
  }
} else {
  kind = args[0]
  filePath = path.resolve(args[1])
}

const result = validateArtifactFile(kind, filePath)
printAndExit({
  file: filePath,
  ...result,
}, result.valid ? 0 : 1)
