# Phase 0: Preflight

Detect the sandbox environment, resolve the target repository branch, and determine whether the build-and-push workflow can complete.

Preflight must not require:

- local Docker daemon
- `docker buildx`
- Sealos login
- region selection
- namespace switching
- GitHub auth prompts at entry; the caller must provide a token or inject `GITHUB_TOKEN`
- direct deploy access

## Expected Inputs

The caller should provide:

- `Repository`: `owner/repo`, `https://github.com/owner/repo`, or a GitHub SSH URL
- `branch`: the branch or ref to build
- `GitHub token`: supplied as `GITHUB_TOKEN` or by the caller and immediately exported into the process environment

Do not print or write the GitHub token to logs, JSON artifacts, Kubernetes YAML, or final responses.

## Step 1: Environment Detection

Run these checks on every execution:

```bash
git --version 2>/dev/null
node --version 2>/dev/null
python3 --version 2>/dev/null
curl --version 2>/dev/null | head -1
which jq 2>/dev/null
kubectl version --client 2>/dev/null || true
buildctl --version 2>/dev/null || true
printenv GITHUB_TOKEN >/dev/null
```

Record:

```text
ENV.git
ENV.node
ENV.python
ENV.curl
ENV.jq
ENV.kubectl
ENV.buildctl
ENV.github_token
```

Notes:

- `git` is required because this workflow checks out the requested repository branch and resolves it to a commit SHA.
- `node` is recommended because helper scripts are written in Node.js.
- `curl` and `jq` are optional accelerators.
- `kubectl` and `buildctl` are required for the GHCR build-and-push path.
- `GITHUB_TOKEN` is required for GHCR push credentials. The skill does not prompt for or refresh GitHub auth.

## Step 2: Capability Classification

Classify findings into:

- immediate stop conditions
- warnings only
- explicit non-requirements

### 2.1 Immediate Stop Conditions

Stop before pipeline work only when one of these is true:

- `Repository` is missing and the current workspace cannot be resolved to a GitHub-backed git repository
- `branch` is missing and the current workspace branch cannot be resolved
- `GITHUB_TOKEN` is missing
- `git` is unavailable
- Node.js is unavailable and the environment cannot run the included helper scripts

### 2.2 Warnings Only

Report but do not stop:

- `python3` missing
- `jq` missing
- `kubectl` missing
- `buildctl` missing

`kubectl` and `buildctl` become blockers before Phase 4 because the expected successful output is a GHCR image push.

`GITHUB_TOKEN` is used for GHCR push credentials and for resolving the publishing owner. Use normal git clone/fetch behavior for public repositories; only use tokenized clone URLs if private repository access explicitly requires it, and never log such URLs.

Resolve token metadata early with:

```bash
GHCR_PREFLIGHT_JSON=$(node "<SKILL_DIR>/../k8s-buildkit-job/scripts/check-ghcr-token.mjs" \
  --token-env GITHUB_TOKEN \
  --require-scope write:packages)
TOKEN_LOGIN=$(printf '%s' "$GHCR_PREFLIGHT_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(JSON.parse(s).login || ""))')
```

Record the resolved login as `PROJECT.registry_owner`. Normalize it to lowercase only when building image paths. Do not print the token value or tokenized URLs.

### 2.3 Explicit Non-Requirements

Record for Brain/caller diagnostics that these are intentionally out of scope for this version:

- Docker daemon and registry login
- Sealos OAuth auth
- region switching
- namespace switching
- direct deploy and rollout operations

## Step 3: Resolve Project Context

Determine what repository branch the skill is preparing and where the build will run from.

### 3.1 Resolve Working Directory

Normalize repository input first:

```text
owner/repo                       -> https://github.com/owner/repo
https://github.com/owner/repo    -> https://github.com/owner/repo
git@github.com:owner/repo.git    -> git@github.com:owner/repo.git
```

Use this order:

1. If Brain/caller explicitly provided `Repository`:

```bash
WORK_DIR=$(mktemp -d)
git clone --depth 1 --branch "<branch>" "<repository-url>" "$WORK_DIR"
GITHUB_URL="<normalized-github-url>"
BRANCH="<branch>"
```

2. Otherwise, if the current directory is already a git worktree matching the resolved repository and branch, use it directly:

```bash
WORK_DIR="${CODEX_GATEWAY_CWD:-$PWD}"
GIT_CMD=(git -c safe.directory="$WORK_DIR")
```

3. If the current directory is not a git worktree but `REPO_URL` exists and points at GitHub, use `REPO_URL` as `GITHUB_URL` and clone the requested branch.

Reject only when neither an explicit `Repository` nor a current git workspace with resolvable GitHub metadata exists.

### 3.2 Detect Git Metadata

```bash
git -c safe.directory="$WORK_DIR" -C "$WORK_DIR" rev-parse --is-inside-work-tree 2>/dev/null
git -c safe.directory="$WORK_DIR" -C "$WORK_DIR" remote get-url origin 2>/dev/null
git -c safe.directory="$WORK_DIR" -C "$WORK_DIR" branch --show-current 2>/dev/null
git -c safe.directory="$WORK_DIR" -C "$WORK_DIR" rev-parse HEAD 2>/dev/null
git -c safe.directory="$WORK_DIR" -C "$WORK_DIR" rev-parse --verify "<branch>" 2>/dev/null || true
```

Record:

```text
PROJECT.work_dir
PROJECT.is_git
PROJECT.github_url
PROJECT.repo_name
PROJECT.branch
PROJECT.commit_sha
PROJECT.registry_owner
PROJECT.source_mode
```

Resolve `PROJECT.github_url` from the explicit `Repository` input first, then `REPO_URL`, then the local `origin` remote when it is a GitHub URL. Parse source `owner/repo` from that GitHub URL and preserve its original casing for traceability. Resolve `PROJECT.branch` from the explicit branch input first, then the current workspace branch. Resolve `PROJECT.commit_sha` to the checked-out commit. Resolve `PROJECT.registry_owner` from the GitHub `/user.login` for `GITHUB_TOKEN`; that login, not the source repository owner, is reused in default image naming.

### 3.3 Read README

Read the first matching README:

```bash
ls "$WORK_DIR"/README* "$WORK_DIR"/readme* 2>/dev/null | head -1
```

Extract:

- project description
- language and framework clues
- run/build instructions
- Docker image references
- env var references

Store the key findings in `PROJECT.readme_summary`.

## Step 4: Ready Summary

At the end of preflight, present:

- resolved working directory
- source mode: current workspace or cloned GitHub URL
- detected GitHub repository, branch, and ref
- resolved GHCR package owner from `GITHUB_TOKEN` login
- whether assessment can run
- whether sandbox helpers like `kubectl` and `GITHUB_TOKEN` are present
- whether the BuildKit phase will use the active sandbox namespace and current service account
- which old deploy-time dependencies are intentionally not required
- whether the sandbox BuildKit phase can push the deployment image to GHCR

Example:

```text
Preflight summary:
  - Project: /path/to/repo
  - Source mode: current-workspace
  - GitHub repo: owner/repo
  - GHCR owner: token-login
  - Branch: main
  - Source ref: <commit sha>
  - Node.js: ready
  - kubectl: available in sandbox
  - GITHUB_TOKEN: injected
  - Build identity: active sandbox namespace + current service account
  - Docker / Sealos auth / deploy API: not required at entry
  - BuildKit readiness: buildctl, kubectl, and GITHUB_TOKEN are ready for GHCR push
```
