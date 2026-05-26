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
├── deployment-output.json    ← compact final response object
├── delivery-manifest.json    ← manifest of generated workflow artifacts
└── crossplane/
    └── ap.yaml               ← Brain Crossplane AP claim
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
  "target_image": "ghcr.io/owner/repo:prepare-tag",
  "brain": {
    "name": "my-app",
    "namespace": "default",
    "project_name": "my-project",
    "region": "example.com",
    "public_access": true,
    "replicas": 1,
    "image_pull_policy": "Always",
    "resources": {
      "requests": { "cpu": "200m", "memory": "204Mi" },
      "limits": { "cpu": "2000m", "memory": "2048Mi" }
    }
  }
}
```

All fields are optional. If a field is present, it overrides the corresponding auto-detected value.

`target_image`, when provided, must be a tagged `ghcr.io/...` image reference. Do not accept non-GHCR targets in this sandbox skill, because the provided GitHub token is the registry credential for the expected push.

`skip_phases` may only skip phases whose required artifacts already exist and validate. It must not skip the BuildKit push phase or the finish phase, because the final response contract depends on `.sealos/build-result.json` and `.sealos/deployment-output.json`. If `crossplane` is skipped, `.sealos/crossplane/ap.yaml` must already be a valid Brain AP claim for the pushed image.

## Resume Detection

This version does not support deploy state or update mode.

If any of these artifacts already exist:

- `.sealos/analysis.json`
- `Dockerfile`
- `.sealos/build-request.json`
- `.sealos/build-result.json`
- `.sealos/deployment-output.json`
- `.sealos/crossplane/ap.yaml`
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
- `.sealos/crossplane/ap.yaml`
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
2. `ghcr.io/<owner>/<repo>:prepare-<short-commit-sha>` from the resolved `Repository` and `COMMIT_SHA`

The selected target must:

- start with `ghcr.io/`
- include `owner/repo`
- include an explicit tag
- not include the GitHub token or any other credential material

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
    "target_image": "ghcr.io/owner/repo:prepare-<tag>"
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

## Phase 5: Generate Brain Crossplane AP

Generate `.sealos/crossplane/ap.yaml` for Brain using the pushed image from `.sealos/build-result.json`.

Key rules:

- emit a single valid Brain AP claim: `apiVersion: example.crossplane.io/v1`, `kind: AP`
- select Brain's default deployment composition with `spec.crossplane.compositionRef.name=aps-deployment-ingress-go-templating`
- set `spec.input.image` to `build-result.json.image.image_ref`
- set `spec.input.network.privatePort` from `.sealos/config.json.brain.port`, `.sealos/config.json.port`, or `analysis.json.port`
- set `spec.input.network.platformAddresses` only when Brain public access is enabled and a routing domain is available
- set `metadata.labels.region` from `.sealos/config.json.brain.region` when public access is expected
- set `spec.input.env` from `analysis.json.env_vars` plus `.sealos/config.json.env_overrides`; stop if a required env var has no value
- set conservative fixed replicas and resources under `spec.resource.replicaStrategy`, `spec.resource.requests`, and `spec.resource.limits`
- do not emit Sealos `Template`, `App`, direct Deployment, Service, Ingress, or EntryPoint resources; Brain's Crossplane Composition owns those generated resources

Generate with:

```bash
node "<SKILL_DIR>/scripts/write-brain-crossplane-ap.mjs" \
  --analysis "$WORK_DIR/.sealos/analysis.json" \
  --build-result "$WORK_DIR/.sealos/build-result.json" \
  --config "$WORK_DIR/.sealos/config.json" \
  --out "$WORK_DIR/.sealos/crossplane/ap.yaml"
```

The generated AP is intended for Brain to apply through its AP create API or by `kubectl apply`. Brain's `aps-deployment-ingress-go-templating` Composition then reconciles Deployment, Service, optional Ingress, EntryPoint, status, and config backup resources. For private GHCR images, the target namespace must contain Brain's `ghcr-cred` image pull secret.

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
    ".sealos/crossplane/ap.yaml",
    ".sealos/deployment-output.json",
    "Dockerfile"
  ],
  "crossplane_path": ".sealos/crossplane/ap.yaml",
  "build_request_path": ".sealos/build-request.json",
  "build_result_path": ".sealos/build-result.json",
  "deployment_output_path": ".sealos/deployment-output.json"
}
```

Write `.sealos/deployment-output.json` from the BuildKit result:

```bash
node "<SKILL_DIR>/scripts/write-deployment-output.mjs" \
  --build-result "$WORK_DIR/.sealos/build-result.json" \
  --out "$WORK_DIR/.sealos/deployment-output.json"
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

Return exactly the compact JSON from `.sealos/deployment-output.json` and nothing else:

```json
{"status":"succeeded","image":"ghcr.io/owner/repo:tag","message":"Deployment image pushed to GHCR","error":null}
```

If the pipeline fails before `build-result.json` exists, write the same shape with `status="failed"`, `image=null`, a concise `message`, and an actionable `error`. Never include the GitHub token in the response.
