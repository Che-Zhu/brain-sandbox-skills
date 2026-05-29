# Build And Prepare Pipeline

After preflight passes, execute Phase 1–6 in order.

`SKILL_DIR` refers to the directory containing this skill's `SKILL.md`. Sibling skills are at `<SKILL_DIR>/../`.

Use `ENV` from preflight to choose between script mode (Node.js available) and fallback mode (AI-native).

This workflow starts from the resolved `Repository`, `branch`, and `GITHUB_TOKEN` from preflight. If preflight cloned a repository branch, `WORK_DIR` points to that shallow clone. If preflight reused the current workspace, `WORK_DIR` points to that sandbox-local path.

## Artifact Directory

All build-and-prepare outputs are written under `.sealos/` in `WORK_DIR`:

```text
<WORK_DIR>/.sealos/
├── config.json               ← optional Brain/runtime configuration overrides
├── analysis.json             ← project analysis snapshot
├── build-request.json        ← build execution contract
├── build-result.json         ← resolved pushed GHCR image result from BuildKit
├── deployment-output.json    ← fixed GitHubDeployResponse API response
├── delivery-manifest.json    ← manifest of generated workflow artifacts
└── crossplane/
    └── resources.yaml        ← rendered multi-document YAML from templates[].manifest
```

JSON artifacts under `.sealos/` are governed by explicit schemas in `<SKILL_DIR>/schemas/`:

- `config.schema.json`
- `analysis.schema.json`
- `build-request.schema.json`
- `deployment-output.schema.json`
- `delivery-manifest.schema.json`
- `../k8s-buildkit-job/schemas/build-result.schema.json`

Validate them with:

```bash
node "<SKILL_DIR>/scripts/validate-artifacts.mjs" --dir "$WORK_DIR"
```

At the start of the pipeline:

```bash
mkdir -p "$WORK_DIR/.sealos" "$WORK_DIR/.sealos/crossplane"
```

## Read runtime config

If `.sealos/config.json` exists, read it first. Brain/runtime-provided values take priority over auto-detection and AI inference throughout the pipeline.

Supported keys:

```json
{
  "port": 8080,
  "node_version": "20",
  "start_command": "node dist/main.js",
  "build_command": "pnpm build:prod",
  "system_deps": ["ffmpeg"],
  "base_image": "node:20-slim",
  "env_overrides": { "NODE_ENV": "production" },
  "skip_phases": ["assess", "crossplane"],
  "target_image": "ghcr.io/token-login/repo:prepare-tag",
  "brain": {
    "name": "my-app",
    "namespace": "default",
    "project_name": "my-project",
    "region": "example.com",
    "public_access": true,
    "replicas": 1,
    "image_pull_policy": "Always",
    "object_storage": {
      "enabled": true,
      "bucket_name": "my-app-bucket",
      "policy": "private"
    },
    "resources": {
      "requests": { "cpu": "200m", "memory": "204Mi" },
      "limits": { "cpu": "2000m", "memory": "2048Mi" }
    },
    "templates": [
      {
        "id": "db:main",
        "role": "database",
        "manifest": {
          "apiVersion": "example.crossplane.io/v1",
          "kind": "DB",
          "metadata": {
            "name": "my-app-postgresql",
            "namespace": "default"
          },
          "spec": {
            "crossplane": {
              "compositionRef": {
                "name": "dbs-postgresql-kubeblocks-go-templating"
              }
            },
            "engine": "postgresql",
            "quota": "xs"
          }
        }
      }
    ],
    "bindings": [
      { "from": "ap:web", "to": "db:main", "type": "env", "env": ["DATABASE_URL"] }
    ],
    "unresolved_inputs": [],
    "warnings": []
  }
}
```

All fields are optional. If a field is present, it overrides the corresponding auto-detected value.

`brain.templates` is the extension point for additional Brain resources discovered or provided by runtime. Each entry becomes one `templates[]` item in the final API response. The `manifest` field is the Crossplane/Kubernetes resource body and must not contain envelope fields such as `id`, `dependsOn`, or `bindings`. Use `brain.bindings` to describe AP-to-DB, AP-to-object-storage, ownership, or secret-reference relationships for callers.

`brain.object_storage` controls automatic S3-compatible bucket generation. When it is omitted, detected `analysis.object_storage=["s3"]` creates an `ObjectStorageBucket` template with `role=object-storage`. Set `brain.object_storage.enabled=false` to suppress this, or provide an explicit object-storage resource through `brain.templates` when Brain/runtime has a more precise plan. Deploying an object storage service such as MinIO or RustFS should be represented as an explicit AP template claim, not as the generic bucket dependency.

`target_image`, when provided, must be a tagged `ghcr.io/...` image reference. Do not accept non-GHCR targets in this sandbox skill, because the provided GitHub token is the registry credential for the expected push.

`skip_phases` may only skip phases whose required artifacts already exist and validate. It must not skip the BuildKit push phase or the finish phase, because the final response contract depends on `.sealos/build-result.json` and `.sealos/deployment-output.json`. If `crossplane` is skipped, `.sealos/deployment-output.json` must already contain a valid `GitHubDeployResponse` whose `templates[].manifest` includes the pushed image, and `.sealos/crossplane/resources.yaml` must match those manifests.

## Resume Detection

This version does not support deploy state or update mode.

If any of these artifacts already exist:

- `.sealos/analysis.json`
- `Dockerfile`
- `.sealos/build-request.json`
- `.sealos/build-result.json`
- `.sealos/deployment-output.json`
- `.sealos/crossplane/resources.yaml`
- `.sealos/delivery-manifest.json`

report to Brain/caller:

`"Found prepare artifacts from a previous run. [list found artifacts]."`

Ask:

`"Resume from existing artifacts, or regenerate from Phase 1?"`

If restart, remove:

- `.sealos/analysis.json`
- `.sealos/build-request.json`
- `.sealos/build-result.json`
- `.sealos/deployment-output.json`
- `.sealos/crossplane/resources.yaml`
- `.sealos/delivery-manifest.json`

## Phase 1: Assess

`WORK_DIR`, `GITHUB_URL`, `REPO_NAME`, `BRANCH`, `COMMIT_SHA`, and README context are already resolved in preflight.

### 1.1 Deterministic Scoring

If Node.js is available:

```bash
node "<SKILL_DIR>/scripts/score-model.mjs" "$WORK_DIR"
```

Output: `{ "score": N, "verdict": "...", "dimensions": {...}, "signals": {...} }`

If Node.js is not available, perform the scoring by reading project files directly and applying:

```text
<SKILL_DIR>/../cloud-native-readiness/knowledge/scoring-criteria.md
```

### 1.2 Decision

- `score < 4` → stop and explain why the project is not suitable for containerized delivery
- `score >= 4` → continue

### 1.3 Write analysis.json

After Phase 1, write `.sealos/analysis.json`:

```json
{
  "generated_at": "<ISO timestamp>",
  "project": {
    "github_url": "<GITHUB_URL>",
    "work_dir": "<WORK_DIR>",
    "repo_name": "<REPO_NAME>",
    "branch": "<BRANCH>"
  },
  "score": { "total": "<N>", "verdict": "<verdict>", "dimensions": {} },
  "language": "<signals.primary_language>",
  "all_languages": ["<all detected languages>"],
  "framework": "<detected framework>",
  "package_manager": "<package manager>",
  "port": "<primary port>",
  "databases": ["<detected database types>"],
  "object_storage": ["<detected object storage types>"],
  "runtime_version": { "<language>": "<major version>", "source": "<detection source>" },
  "env_vars": {},
  "has_dockerfile": false,
  "complexity_tier": "<L1|L2|L3>",
  "image_ref": null
}
```

If `.sealos/config.json` exists, apply Brain/runtime overrides.

## Phase 2: Dockerfile

Reuse, repair, or generate a Dockerfile.

Use internal dockerfile skill references as needed:

```text
<SKILL_DIR>/../dockerfile-skill/modules/analyze.md
<SKILL_DIR>/../dockerfile-skill/modules/generate.md
<SKILL_DIR>/../dockerfile-skill/knowledge/error-patterns.md
```

Phase 2 output:

- `Dockerfile`
- optional `.dockerignore`
- updated `analysis.json.has_dockerfile`

## Phase 3: Confirm Sandbox Build Context

The Kubernetes BuildKit executor runs a temporary `buildkitd` Job and Service. The sandbox process runs `buildctl` and sends the local build context from `WORK_DIR`.

That downstream Job must run in the active sandbox namespace and inherit the current sandbox service account when it can be resolved. Do not assume the namespace is `default`.

Before the BuildKit handoff, ensure Phase 2 build inputs are present under `WORK_DIR` and can be read by the sandbox process.

### 3.1 Resolve build paths

Determine:

```text
build.context_path      # usually "." or a subdirectory such as "site"
build.dockerfile_path   # Dockerfile path relative to WORK_DIR, such as "Dockerfile" or "site/Dockerfile"
```

These paths must be relative and must not escape the repository.

For the current repository layout, prefer the actual application directory. Do not force root `Dockerfile` when the project uses a subdirectory Dockerfile.

### 3.2 Verify local build inputs

Before invoking `k8s-buildkit-job`, verify:

```bash
test -d "$WORK_DIR/<context_path>"
test -f "$WORK_DIR/<dockerfile_path>"
buildctl --version
```

If any check fails, stop before invoking `k8s-buildkit-job`.

### 3.3 Source contract

Write build requests with:

```json
"source": {
  "type": "sandbox-context",
  "github_url": "<GITHUB_URL>",
  "repo": "owner/repo",
  "branch": "<BRANCH>",
  "ref": "<resolved workspace commit sha>",
  "work_dir": "<WORK_DIR>"
}
```

`source.ref` is retained for traceability. It is not the build source for `k8s-buildkit-job`; the build source is the sandbox-local `source.work_dir` plus `build.context_path` and `build.dockerfile_path`.

## Phase 4: Build And Push

This phase replaces local image build and push with build-request generation plus sandbox BuildKit execution. A successful run must push a tagged deployment image to GHCR.

### 4.1 Determine target image

Choose the target image in this order:

1. `.sealos/config.json.target_image`
2. `ghcr.io/<token-login>/<normalized-source-repo>:prepare-<short-commit-sha>` from the resolved `GITHUB_TOKEN` login, resolved source repository, and `COMMIT_SHA`

The selected target must:

- start with `ghcr.io/`
- use the token login as the default owner, lowercased for the image path
- use a lowercased, GHCR-safe source repo leaf as the package name
- include an explicit tag
- not include the GitHub token or any other credential material
- be public after the push

### 4.2 Write build-request.json

Write `.sealos/build-request.json`:

```json
{
  "version": "1.0",
  "generated_at": "<ISO timestamp>",
  "source": {
    "type": "sandbox-context",
    "github_url": "<GITHUB_URL>",
    "repo": "owner/repo",
    "branch": "<BRANCH>",
    "ref": "<resolved workspace commit sha>",
    "work_dir": "<WORK_DIR>"
  },
  "mode": "build-required",
  "image": {
    "image_ref": null,
    "target_image": "ghcr.io/<token-login>/<normalized-source-repo>:prepare-<tag>",
    "visibility": "public",
    "registry_owner": "<lowercase-token-login>"
  },
  "build": {
    "context_path": "<context path, e.g. . or site>",
    "dockerfile_path": "<Dockerfile path, e.g. Dockerfile or site/Dockerfile>",
    "build_args": {}
  },
  "runtime": {
    "port": 3000
  }
}
```

For a subdirectory app, use the real relative paths, for example `context_path="site"` and `dockerfile_path="site/Dockerfile"`.

Important:

- always write `build-request.json`
- `mode` must be `build-required`
- `source.work_dir`, `build.context_path`, and `build.dockerfile_path` must point to readable sandbox-local build inputs
- `source.branch` must preserve the requested branch or ref
- `source.ref` must be the resolved 40-character commit SHA
- `image.registry_owner` must be the lowercase GitHub login resolved from `GITHUB_TOKEN`
- `image.visibility` must be `public`

Use the helper to avoid source-owner/publish-owner drift:

```bash
node "<SKILL_DIR>/scripts/resolve-target-image.mjs" \
  --repository "<GITHUB_URL>" \
  --token-login "<TOKEN_LOGIN>" \
  --commit-sha "<COMMIT_SHA>" \
  ${TARGET_IMAGE:+--target-image "$TARGET_IMAGE"}
```

### 4.3 Resolve build-result.json

`brain-github-deploy` owns the overall chain, but delegates actual build execution to the sibling skill:

```text
<SKILL_DIR>/../k8s-buildkit-job/
```

Require these capabilities at this point:

- `kubectl`
- `buildctl`
- `GITHUB_TOKEN`
- permission to create Jobs, Services, Pods, and Secrets in the active namespace through the sandbox-provided kubeconfig and current service account

Then execute the `k8s-buildkit-job` workflow using the just-written `.sealos/build-request.json`:

1. run `../k8s-buildkit-job/modules/preflight.md`
2. run `../k8s-buildkit-job/modules/build-request.md`
3. run `../k8s-buildkit-job/modules/registry-auth.md`
4. run `../k8s-buildkit-job/modules/job-template.md`
5. run `../k8s-buildkit-job/modules/run-and-watch.md`
6. run `../k8s-buildkit-job/modules/result.md`

Expected output:

- `.sealos/build-result.json`

Stop the pipeline if `.sealos/build-result.json.status` is `failed`.
Stop the pipeline if `.sealos/build-result.json.status` is anything other than `succeeded`; the final success contract requires a pushed GHCR image.
Stop the pipeline if `.sealos/build-result.json.image.visibility` is not `public`; Brain must not return success for an image that cannot be pulled publicly.

## Phase 5: Generate Brain Templates

Generate `.sealos/deployment-output.json` and `.sealos/crossplane/resources.yaml` for Brain using the pushed image from `.sealos/build-result.json`.

Key rules:

- emit a single fixed API response object: `apiVersion=brain.skills.sh/v1alpha1`, `kind=GitHubDeployResponse`
- emit one or more `templates[]`; each `templates[].manifest` must be a valid Brain/Crossplane claim or explicitly allowed Kubernetes support resource
- always include the application AP template as `id=ap:web`, `kind=AP`, `role=application`
- select Brain's default deployment composition for `ap:web` with `spec.crossplane.compositionRef.name=aps-deployment-ingress-go-templating`
- set `ap:web.manifest.spec.input.image` to `build-result.json.image.image_ref`
- set `ap:web.manifest.spec.input.network.privatePort` from `.sealos/config.json.brain.port`, `.sealos/config.json.port`, or `analysis.json.port`
- set `ap:web.manifest.spec.input.network.platformAddresses` only when Brain public access is enabled and a routing domain is available
- set `ap:web.manifest.metadata.labels.region` from `.sealos/config.json.brain.region` when public access is expected
- set `ap:web.manifest.spec.input.env` from generated managed-database connection env, `analysis.json.env_vars`, and `.sealos/config.json.env_overrides`; if required env values remain missing after database env generation and overrides, set `mode=needs_input` and list them in `unresolvedInputs`
- set conservative fixed replicas and resources under `ap:web.manifest.spec.resource.replicaStrategy`, `spec.resource.requests`, and `spec.resource.limits`
- auto-generate Brain `DB` templates for detected managed databases (`postgres`, `mysql`, `mongodb`, `redis`) unless equivalent templates are already supplied
- generate matched database URL env vars such as `DATABASE_URL`, `POSTGRES_PRISMA_URL`, `MYSQL_URL`, `MONGODB_URI`, or `REDIS_URL` in the AP manifest from the managed DB connection secret; keep ambiguous generic names like `DB_URL` unresolved when multiple primary databases exist
- auto-generate an `objectstorage.sealos.io/v1` `ObjectStorageBucket` template for detected S3-compatible object storage unless disabled or explicitly supplied
- put dependency resources such as DB claims, object storage bucket resources, object storage AP service templates, Project claims, Tasks, DEs, or Notifs in additional `templates[]` entries, not inside the AP manifest
- put resource graph metadata in response-level `applyOrder`, `templates[].dependsOn`, and `bindings`; never put those fields inside `templates[].manifest`
- do not emit legacy Sealos `Template`, `App`, direct Deployment, Service, Ingress, or EntryPoint resources for the generic deployment path; Brain's Crossplane Compositions own generated resources

Generate with:

```bash
node "<SKILL_DIR>/scripts/write-brain-deploy-response.mjs" \
  --analysis "$WORK_DIR/.sealos/analysis.json" \
  --build-result "$WORK_DIR/.sealos/build-result.json" \
  --config "$WORK_DIR/.sealos/config.json" \
  --out "$WORK_DIR/.sealos/deployment-output.json" \
  --yaml-out "$WORK_DIR/.sealos/crossplane/resources.yaml"
```

The generated response is intended for Brain or another caller to parse directly. To deploy, apply each `templates[].manifest` in `applyOrder`, or apply the rendered `.sealos/crossplane/resources.yaml` when a YAML interface is required. Brain's `aps-deployment-ingress-go-templating` Composition then reconciles Deployment, Service, optional Ingress, EntryPoint, status, and config backup resources. For private GHCR images, the target namespace must contain Brain's `ghcr-cred` image pull secret.

## Phase 6: Finish

Write `.sealos/delivery-manifest.json`:

```json
{
  "version": "1.0",
  "generated_at": "<ISO timestamp>",
  "artifacts": [
    ".sealos/analysis.json",
    ".sealos/build-request.json",
    ".sealos/build-result.json",
    ".sealos/crossplane/resources.yaml",
    ".sealos/deployment-output.json",
    "Dockerfile"
  ],
  "crossplane_path": ".sealos/crossplane/resources.yaml",
  "build_request_path": ".sealos/build-request.json",
  "build_result_path": ".sealos/build-result.json",
  "deployment_output_path": ".sealos/deployment-output.json"
}
```

If Phase 5 did not already write `.sealos/deployment-output.json`, write it from the BuildKit result:

```bash
node "<SKILL_DIR>/scripts/write-brain-deploy-response.mjs" \
  --analysis "$WORK_DIR/.sealos/analysis.json" \
  --build-result "$WORK_DIR/.sealos/build-result.json" \
  --config "$WORK_DIR/.sealos/config.json" \
  --out "$WORK_DIR/.sealos/deployment-output.json" \
  --yaml-out "$WORK_DIR/.sealos/crossplane/resources.yaml"
```

If the pipeline fails before `.sealos/build-result.json` exists, write a failed output with the same helper:

```bash
node "<SKILL_DIR>/scripts/write-deployment-output.mjs" \
  --status failed \
  --error "<actionable error>" \
  --out "$WORK_DIR/.sealos/deployment-output.json"
```

Run validation:

```bash
node "<SKILL_DIR>/scripts/validate-artifacts.mjs" --dir "$WORK_DIR"
```

At the end, present:

Return exactly the JSON from `.sealos/deployment-output.json` and nothing else:

```json
{"apiVersion":"brain.skills.sh/v1alpha1","kind":"GitHubDeployResponse","status":"succeeded","mode":"deployable","message":"Image built and Brain templates generated","error":null,"source":{"repository":"https://github.com/owner/repo","branch":"main","commit":"0123456789abcdef0123456789abcdef01234567"},"image":{"ref":"ghcr.io/owner/repo:tag","digest":null},"templates":[],"applyOrder":[],"bindings":[],"unresolvedInputs":[],"warnings":[]}
```

If the pipeline fails before `build-result.json` exists, write the same shape with `status="failed"`, `mode="build_failed"` or `unsupported`, `image.ref=null`, a concise `message`, and an actionable `error`. Never include the GitHub token in the response.
