#!/usr/bin/env node

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SCHEMA_DIR = path.join(__dirname, '..', 'schemas')
const BUILDKIT_SCHEMA_DIR = path.join(__dirname, '..', '..', 'k8s-buildkit-job', 'schemas')

const SCHEMA_FILES = {
  config: 'config.schema.json',
  analysis: 'analysis.schema.json',
  'build-request': 'build-request.schema.json',
  'build-result': { dir: BUILDKIT_SCHEMA_DIR, file: 'build-result.schema.json' },
  'delivery-manifest': 'delivery-manifest.schema.json',
  'deployment-output': 'deployment-output.schema.json',
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isIsoDateTime(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function isCommitSha(value) {
  return typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value)
}

function isSafeRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0) return false
  if (path.isAbsolute(value)) return false
  const normalized = path.posix.normalize(value.replaceAll('\\', '/'))
  return normalized !== '..' && !normalized.startsWith('../')
}

function formatPath(pointer, suffix = '') {
  return `${pointer}${suffix}`
}

function pushError(errors, pointer, message) {
  errors.push({ path: pointer, message })
}

function validateType(expectedType, value) {
  switch (expectedType) {
    case 'object':
      return isPlainObject(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'integer':
      return Number.isInteger(value)
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return false
  }
}

function validateAgainstSchema(schema, value, pointer = '$', errors = []) {
  if (schema.$ref) {
    const refSchema = resolveLocalRef(schema.$ref)
    validateAgainstSchema(refSchema, value, pointer, errors)
    return errors
  }

  if (schema.anyOf) {
    const branches = schema.anyOf.map((candidate) => {
      const branchErrors = []
      validateAgainstSchema(candidate, value, pointer, branchErrors)
      return branchErrors
    })

    if (!branches.some((branchErrors) => branchErrors.length === 0)) {
      pushError(errors, pointer, 'does not match any allowed schema')
    }
    return errors
  }

  if (schema.oneOf) {
    const branches = schema.oneOf.map((candidate) => {
      const branchErrors = []
      validateAgainstSchema(candidate, value, pointer, branchErrors)
      return branchErrors
    })
    const validCount = branches.filter((branchErrors) => branchErrors.length === 0).length
    if (validCount !== 1) {
      pushError(errors, pointer, `expected exactly one schema match, got ${validCount}`)
    }
    return errors
  }

  if (schema.allOf) {
    for (const candidate of schema.allOf) {
      validateAgainstSchema(candidate, value, pointer, errors)
    }
  }

  if (schema.if) {
    const conditionErrors = []
    validateAgainstSchema(schema.if, value, pointer, conditionErrors)
    if (conditionErrors.length === 0 && schema.then) {
      validateAgainstSchema(schema.then, value, pointer, errors)
    }
    if (conditionErrors.length > 0 && schema.else) {
      validateAgainstSchema(schema.else, value, pointer, errors)
    }
  }

  if (Object.prototype.hasOwnProperty.call(schema, 'const') && value !== schema.const) {
    pushError(errors, pointer, `must equal ${JSON.stringify(schema.const)}`)
    return errors
  }

  if (schema.enum && !schema.enum.includes(value)) {
    pushError(errors, pointer, `must be one of ${schema.enum.join(', ')}`)
    return errors
  }

  if (schema.type && !validateType(schema.type, value)) {
    pushError(errors, pointer, `must be of type ${schema.type}`)
    return errors
  }

  switch (schema.type) {
    case 'object':
      validateObjectSchema(schema, value, pointer, errors)
      break
    case 'array':
      validateArraySchema(schema, value, pointer, errors)
      break
    case 'string':
      validateStringSchema(schema, value, pointer, errors)
      break
    case 'integer':
    case 'number':
      validateNumberSchema(schema, value, pointer, errors)
      break
    default:
      if (
        isPlainObject(value) &&
        (
          schema.required ||
          schema.properties ||
          schema.patternProperties ||
          Object.prototype.hasOwnProperty.call(schema, 'additionalProperties') ||
          typeof schema.minProperties === 'number'
        )
      ) {
        validateObjectSchema(schema, value, pointer, errors)
      }
      break
  }

  return errors
}

const schemaStack = []

function resolveLocalRef(ref) {
  if (!ref.startsWith('#/')) {
    throw new Error(`Unsupported schema ref: ${ref}`)
  }

  const root = schemaStack[schemaStack.length - 1]
  if (!root) {
    throw new Error(`Cannot resolve schema ref without root schema: ${ref}`)
  }

  return ref
    .slice(2)
    .split('/')
    .reduce((current, part) => {
      const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
      if (!Object.prototype.hasOwnProperty.call(current, key)) {
        throw new Error(`Schema ref not found: ${ref}`)
      }
      return current[key]
    }, root)
}

function validateObjectSchema(schema, value, pointer, errors) {
  const keys = Object.keys(value)

  if (schema.required) {
    for (const requiredKey of schema.required) {
      if (!Object.prototype.hasOwnProperty.call(value, requiredKey)) {
        pushError(errors, pointer, `missing required property ${requiredKey}`)
      }
    }
  }

  if (typeof schema.minProperties === 'number' && keys.length < schema.minProperties) {
    pushError(errors, pointer, `must have at least ${schema.minProperties} properties`)
  }

  const properties = schema.properties || {}
  const patternProperties = schema.patternProperties || {}
  const compiledPatterns = Object.entries(patternProperties).map(([pattern, childSchema]) => ({
    regex: new RegExp(pattern),
    schema: childSchema,
  }))

  for (const [key, childValue] of Object.entries(value)) {
    const childPointer = formatPath(pointer, `.${key}`)

    if (Object.prototype.hasOwnProperty.call(properties, key)) {
      validateAgainstSchema(properties[key], childValue, childPointer, errors)
      continue
    }

    const matched = compiledPatterns.filter(({ regex }) => regex.test(key))
    if (matched.length > 0) {
      for (const candidate of matched) {
        validateAgainstSchema(candidate.schema, childValue, childPointer, errors)
      }
      continue
    }

    if (schema.additionalProperties === false) {
      pushError(errors, childPointer, 'is not allowed')
      continue
    }

    if (isPlainObject(schema.additionalProperties)) {
      validateAgainstSchema(schema.additionalProperties, childValue, childPointer, errors)
    }
  }
}

function validateArraySchema(schema, value, pointer, errors) {
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
    pushError(errors, pointer, `must contain at least ${schema.minItems} items`)
  }

  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
    pushError(errors, pointer, `must contain at most ${schema.maxItems} items`)
  }

  if (schema.uniqueItems) {
    const seen = new Set()
    for (let index = 0; index < value.length; index++) {
      const encoded = JSON.stringify(value[index])
      if (seen.has(encoded)) {
        pushError(errors, formatPath(pointer, `[${index}]`), 'must be unique')
      }
      seen.add(encoded)
    }
  }

  if (schema.items) {
    for (let index = 0; index < value.length; index++) {
      validateAgainstSchema(schema.items, value[index], formatPath(pointer, `[${index}]`), errors)
    }
  }
}

function validateStringSchema(schema, value, pointer, errors) {
  if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
    pushError(errors, pointer, `must be at least ${schema.minLength} characters long`)
  }

  if (schema.pattern && !(new RegExp(schema.pattern).test(value))) {
    pushError(errors, pointer, `must match pattern ${schema.pattern}`)
  }

  if (schema.format === 'date-time' && !isIsoDateTime(value)) {
    pushError(errors, pointer, 'must be a valid ISO 8601 date-time')
  }
}

function validateNumberSchema(schema, value, pointer, errors) {
  if (typeof schema.minimum === 'number' && value < schema.minimum) {
    pushError(errors, pointer, `must be >= ${schema.minimum}`)
  }

  if (typeof schema.maximum === 'number' && value > schema.maximum) {
    pushError(errors, pointer, `must be <= ${schema.maximum}`)
  }
}

function loadSchema(kind) {
  const schemaRef = SCHEMA_FILES[kind]
  if (!schemaRef) {
    throw new Error(`Unknown artifact kind: ${kind}`)
  }

  if (typeof schemaRef === 'string') {
    return JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, schemaRef), 'utf-8'))
  }

  return JSON.parse(fs.readFileSync(path.join(schemaRef.dir, schemaRef.file), 'utf-8'))
}

function validateAnalysisSemantics(data, errors) {
  if (!data.all_languages.includes(data.language)) {
    pushError(errors, '$.all_languages', 'must include the primary language')
  }

  const dimensionTotal = Object.values(data.score.dimensions).reduce((sum, value) => sum + value, 0)
  if (data.score.total !== dimensionTotal) {
    pushError(errors, '$.score.total', `must equal the sum of score.dimensions (${dimensionTotal})`)
  }

  if (!Object.prototype.hasOwnProperty.call(data.runtime_version, data.language)) {
    pushError(errors, '$.runtime_version', `must include a version field for primary language ${data.language}`)
  }

  if (typeof data.image_ref === 'string' && !data.image_ref.includes(':')) {
    pushError(errors, '$.image_ref', 'must include an explicit image tag')
  }
}

function validateConfigSemantics(data, errors) {
  if (
    typeof data.target_image === 'string' &&
    !/^ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+:[^\s:]+$/.test(data.target_image)
  ) {
    pushError(errors, '$.target_image', 'must be a tagged lowercase ghcr.io image reference')
  }
}

function validateBuildRequestSemantics(data, errors) {
  const { mode, image, build, source } = data

  if (mode !== 'build-required') {
    pushError(errors, '$.mode', 'must be build-required for the GHCR deployment image flow')
  }

  if (mode === 'build-required') {
    if (typeof image.target_image !== 'string' || image.target_image.length === 0) {
      pushError(errors, '$.image.target_image', 'must be a non-empty image reference when mode is build-required')
    }

    if (image.image_ref !== null) {
      pushError(errors, '$.image.image_ref', 'must be null before the BuildKit push resolves the image')
    }
  }

  for (const [pointer, imageRef] of [
    ['$.image.image_ref', image.image_ref],
    ['$.image.target_image', image.target_image],
  ]) {
    if (typeof imageRef === 'string' && !imageRef.includes(':')) {
      pushError(errors, pointer, 'must include an explicit image tag')
    }
  }

  if (
    typeof image.target_image === 'string' &&
    !/^ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+:[^\s:]+$/.test(image.target_image)
  ) {
    pushError(errors, '$.image.target_image', 'must be a tagged lowercase ghcr.io image reference')
  }

  if (image.visibility !== 'public') {
    pushError(errors, '$.image.visibility', 'must be public so Brain deployments can pull the image without source-owner package permissions')
  }

  if (typeof image.registry_owner !== 'string' || image.registry_owner.length === 0) {
    pushError(errors, '$.image.registry_owner', 'must record the GITHUB_TOKEN login used as the GHCR package owner')
  }

  if (
    typeof image.target_image === 'string' &&
    typeof image.registry_owner === 'string' &&
    image.target_image.split('/')[1] !== image.registry_owner.toLowerCase()
  ) {
    pushError(errors, '$.image.registry_owner', 'must match the owner segment of image.target_image')
  }

  if (!isSafeRelativePath(build.context_path)) {
    pushError(errors, '$.build.context_path', 'must be a safe relative path inside the repository')
  }

  if (!isSafeRelativePath(build.dockerfile_path)) {
    pushError(errors, '$.build.dockerfile_path', 'must be a safe relative path inside the repository')
  }

  if (source.type !== 'sandbox-context') {
    pushError(errors, '$.source.type', 'must be sandbox-context for the current k8s sandbox BuildKit workflow')
  }

  if (typeof source.github_url !== 'string' || source.github_url.length === 0) {
    pushError(errors, '$.source.github_url', 'must be set so the build remains traceable to a GitHub repository')
  }

  if (typeof source.repo !== 'string' || source.repo.length === 0) {
    pushError(errors, '$.source.repo', 'must be set so build traceability can use source owner/repo metadata')
  }

  if (typeof source.branch !== 'string' || source.branch.length === 0) {
    pushError(errors, '$.source.branch', 'must be set to the requested branch or ref')
  }

  if (source.ref === 'HEAD') {
    pushError(errors, '$.source.ref', 'must be resolved to a concrete commit SHA')
  }

  if (!isCommitSha(source.ref)) {
    pushError(errors, '$.source.ref', 'must be a full 40-character commit SHA')
  }

  if (!path.isAbsolute(source.work_dir)) {
    pushError(errors, '$.source.work_dir', 'must be an absolute sandbox path')
  }
}

function validateBuildResultSemantics(data, errors) {
  if (data.mode !== 'build-required') {
    pushError(errors, '$.mode', 'must be build-required for the GHCR deployment image flow')
  }

  if (typeof data.image?.image_ref === 'string' && !data.image.image_ref.includes(':')) {
    pushError(errors, '$.image.image_ref', 'must include an explicit image tag')
  }

  if (
    typeof data.image?.image_ref === 'string' &&
    !/^ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+:[^\s:]+$/.test(data.image.image_ref)
  ) {
    pushError(errors, '$.image.image_ref', 'must be a tagged lowercase ghcr.io image reference')
  }

  if (data.image?.visibility !== 'public') {
    pushError(errors, '$.image.visibility', 'must be public after the GHCR visibility check')
  }

  if (typeof data.source?.branch !== 'string' || data.source.branch.length === 0) {
    pushError(errors, '$.source.branch', 'must be set to the requested branch or ref')
  }

  if (data.status === 'succeeded') {
    if (!isPlainObject(data.kubernetes)) {
      pushError(errors, '$.kubernetes', 'must be present when status is succeeded')
    }

    if (Object.prototype.hasOwnProperty.call(data, 'error')) {
      pushError(errors, '$.error', 'must not be present when status is succeeded')
    }
  }

  if (data.status === 'failed') {
    if (!isPlainObject(data.error)) {
      pushError(errors, '$.error', 'must be present when status is failed')
    }
  }
}

function validateDeliveryManifestSemantics(data, errors) {
  const artifactSet = new Set(data.artifacts)

  for (const requiredArtifact of [
    '.sealos/analysis.json',
    '.sealos/build-request.json',
    '.sealos/build-result.json',
    '.sealos/crossplane/resources.yaml',
    '.sealos/deployment-output.json',
  ]) {
    if (!artifactSet.has(requiredArtifact)) {
      pushError(errors, '$.artifacts', `must include ${requiredArtifact}`)
    }
  }

  if (!artifactSet.has(data.crossplane_path)) {
    pushError(errors, '$.crossplane_path', 'must be present in artifacts')
  }

  if (!artifactSet.has(data.build_request_path)) {
    pushError(errors, '$.build_request_path', 'must be present in artifacts')
  }

  if (!artifactSet.has(data.build_result_path)) {
    pushError(errors, '$.build_result_path', 'must be present in artifacts')
  }

  if (!artifactSet.has(data.deployment_output_path)) {
    pushError(errors, '$.deployment_output_path', 'must be present in artifacts')
  }
}

function validateDeploymentTemplates(data, errors) {
  const apTemplates = data.templates.filter((entry) => (
    entry.manifest?.apiVersion === 'example.crossplane.io/v1' &&
    entry.manifest?.kind === 'AP'
  ))

  if (apTemplates.length === 0) {
    pushError(errors, '$.templates', 'must include an example.crossplane.io/v1 AP template')
    return
  }

  if (data.templates.some((entry) => entry.manifest?.kind === 'Template' || entry.manifest?.apiVersion === 'app.sealos.io/v1')) {
    pushError(errors, '$.templates', 'must not include legacy Sealos Template resources')
  }

  if (
    typeof data.image?.ref === 'string' &&
    !apTemplates.some((entry) => entry.manifest?.spec?.input?.image === data.image.ref)
  ) {
    pushError(errors, '$.templates', 'must include the deployment image in an AP spec.input.image field')
  }
}

function validateDeploymentOutputSemantics(data, errors) {
  if (data.status === 'succeeded') {
    if (
      typeof data.image?.ref !== 'string' ||
      !/^ghcr\.io\/[^\s:]+\/[^\s:]+:[^\s:]+$/.test(data.image.ref)
    ) {
      pushError(errors, '$.image.ref', 'must be a tagged ghcr.io image when status is succeeded')
    }

    if (data.error !== null) {
      pushError(errors, '$.error', 'must be null when status is succeeded')
    }

    validateDeploymentTemplates(data, errors)
  }

  if (data.status === 'failed') {
    if (data.image.ref !== null) {
      pushError(errors, '$.image.ref', 'must be null when status is failed')
    }

    if (typeof data.error !== 'string' || data.error.length === 0) {
      pushError(errors, '$.error', 'must be a non-empty string when status is failed')
    }
  }

  const templateIds = new Set()
  for (let index = 0; index < data.templates.length; index += 1) {
    const template = data.templates[index]
    const pointer = `$.templates[${index}]`

    if (templateIds.has(template.id)) {
      pushError(errors, `${pointer}.id`, 'must be unique')
    }
    templateIds.add(template.id)

    if (template.apiVersion !== template.manifest.apiVersion) {
      pushError(errors, `${pointer}.apiVersion`, 'must match manifest.apiVersion')
    }

    if (template.kind !== template.manifest.kind) {
      pushError(errors, `${pointer}.kind`, 'must match manifest.kind')
    }

    if (template.name !== template.manifest.metadata?.name) {
      pushError(errors, `${pointer}.name`, 'must match manifest.metadata.name')
    }

    if (template.namespace !== template.manifest.metadata?.namespace) {
      pushError(errors, `${pointer}.namespace`, 'must match manifest.metadata.namespace')
    }

    const expectedApiVersion = apiVersionForTemplateKind(template.kind)
    if (expectedApiVersion && template.manifest.apiVersion !== expectedApiVersion) {
      pushError(errors, `${pointer}.manifest.apiVersion`, `must be ${expectedApiVersion} for kind ${template.kind}`)
    }

    if (template.kind === 'ObjectStorageBucket' && !['private', 'publicRead', 'publicReadwrite'].includes(template.manifest.spec?.policy)) {
      pushError(errors, `${pointer}.manifest.spec.policy`, 'must be private, publicRead, or publicReadwrite')
    }

    if (template.manifest.kind === 'Template' || template.manifest.apiVersion === 'app.sealos.io/v1') {
      pushError(errors, `${pointer}.manifest`, 'must not contain legacy Sealos Template resources')
    }
  }

  for (let index = 0; index < data.applyOrder.length; index += 1) {
    const id = data.applyOrder[index]
    if (!templateIds.has(id)) {
      pushError(errors, `$.applyOrder[${index}]`, 'must reference an existing template id')
    }
  }

  for (let index = 0; index < data.templates.length; index += 1) {
    for (let depIndex = 0; depIndex < data.templates[index].dependsOn.length; depIndex += 1) {
      const id = data.templates[index].dependsOn[depIndex]
      if (!templateIds.has(id)) {
        pushError(errors, `$.templates[${index}].dependsOn[${depIndex}]`, 'must reference an existing template id')
      }
    }
  }

  for (let index = 0; index < data.bindings.length; index += 1) {
    const binding = data.bindings[index]
    if (!templateIds.has(binding.from)) {
      pushError(errors, `$.bindings[${index}].from`, 'must reference an existing template id')
    }
    if (!templateIds.has(binding.to)) {
      pushError(errors, `$.bindings[${index}].to`, 'must reference an existing template id')
    }
  }

  if (data.mode === 'deployable' && data.unresolvedInputs.length > 0) {
    pushError(errors, '$.unresolvedInputs', 'must be empty when mode is deployable')
  }
}

function apiVersionForTemplateKind(kind) {
  switch (kind) {
    case 'AP':
    case 'DB':
    case 'Project':
    case 'DE':
    case 'EntryPoint':
    case 'Task':
    case 'Notif':
      return 'example.crossplane.io/v1'
    case 'ObjectStorageBucket':
      return 'objectstorage.sealos.io/v1'
    case 'Secret':
    case 'ConfigMap':
      return 'v1'
    default:
      return null
  }
}

const SEMANTIC_VALIDATORS = {
  config: validateConfigSemantics,
  analysis: validateAnalysisSemantics,
  'build-request': validateBuildRequestSemantics,
  'build-result': validateBuildResultSemantics,
  'delivery-manifest': validateDeliveryManifestSemantics,
  'deployment-output': validateDeploymentOutputSemantics,
}

export function inferArtifactKind(filePath) {
  const baseName = path.basename(filePath)
  switch (baseName) {
    case 'config.json':
      return 'config'
    case 'analysis.json':
      return 'analysis'
    case 'build-request.json':
      return 'build-request'
    case 'build-result.json':
      return 'build-result'
    case 'delivery-manifest.json':
      return 'delivery-manifest'
    case 'deployment-output.json':
      return 'deployment-output'
    default:
      return null
  }
}

export function validateArtifactData(kind, data) {
  const schema = loadSchema(kind)
  const errors = []

  schemaStack.push(schema)
  try {
    validateAgainstSchema(schema, data, '$', errors)
    if (errors.length === 0) {
      SEMANTIC_VALIDATORS[kind](data, errors)
    }
  } finally {
    schemaStack.pop()
  }

  return {
    kind,
    valid: errors.length === 0,
    errors,
  }
}

export function validateArtifactFile(kind, filePath) {
  const raw = fs.readFileSync(filePath, 'utf-8')
  let data
  try {
    data = JSON.parse(raw)
  } catch (error) {
    return {
      kind,
      valid: false,
      errors: [{ path: '$', message: `invalid JSON: ${error.message}` }],
    }
  }

  return validateArtifactData(kind, data)
}
