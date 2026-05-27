# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## What This Project Is

Brain Sandbox Skills is a skills repository for Brain sandbox workflows in the `skills.sh` ecosystem. This repo contains a Brain-only GitHub deploy skill plus supporting helper scripts and eval fixtures. The real caller is Brain, not an end user manually invoking the skill.

## Commands

This repo does not have a single top-level app build.

- Most work happens directly under `skills/**`
- Run helper scripts with `node <path-to-script>.mjs`
- Keep `skills/brain-github-deploy/evals/` in sync when skill behavior changes

## Architecture

### Skill dependency graph
```text
brain-github-deploy (Brain internal entry point: /brain-github-deploy)
  ├→ cloud-native-readiness   (Phase 1: score 0-12)
  ├→ dockerfile-skill         (Phase 2: generate Dockerfile)
  ├→ k8s-buildkit-job         (Phase 4: BuildKit build and GHCR push)
  └→ write-brain-deploy-response.mjs (Phase 5: image → Brain resource templates)
```

### Skill module pattern
Each skill follows the same structure:
- `SKILL.md` — entry point with YAML frontmatter (name, version, allowed-tools, compatibility)
- `modules/*.md` — phased execution logic (preflight, assess, generate, build, deploy)
- `scripts/*.mjs` — Node.js executables (scoring, artifact validation, build, final output)
- `knowledge/*.md` — error patterns, best practices, scoring criteria
- `config.json` — runtime config (OAuth, regions)

Skills reference paths with `<SKILL_DIR>` for self and `<SKILL_DIR>/../other-skill/` for siblings.

### Deployment pipeline (brain-github-deploy)
```text
Preflight → Assess → Dockerfile → Build Context → Build & Push → Brain Templates → Finish
```

The skill expects Brain to supply three inputs: `Repository`, `branch`, and a GitHub token through `GITHUB_TOKEN` or equivalent caller injection. The token is used for GHCR push credentials and must never be printed, logged, or written to artifacts.

The current sandbox skill always writes `mode=build-required` and expects the `k8s-buildkit-job` sibling skill to push a tagged `ghcr.io/<owner>/<repo>:<tag>` image. It does not perform Sealos auth, direct deploy, rollout verification, or in-place update mode.

Artifacts are tracked in `.sealos/analysis.json`, `.sealos/build-request.json`, `.sealos/build-result.json`, `.sealos/crossplane/resources.yaml`, `.sealos/deployment-output.json`, and `.sealos/delivery-manifest.json`.

The final Brain-visible response must be exactly the fixed `GitHubDeployResponse` JSON from `.sealos/deployment-output.json`. It contains the pushed image plus one or more templates whose `manifest` fields are applyable Brain/Crossplane or supported platform resources:

```json
{"apiVersion":"brain.skills.sh/v1alpha1","kind":"GitHubDeployResponse","status":"succeeded","mode":"deployable","message":"Image built and Brain templates generated","error":null,"source":{"repository":"https://github.com/owner/repo","branch":"main","commit":"0123456789abcdef0123456789abcdef01234567"},"image":{"ref":"ghcr.io/owner/repo:tag","digest":null},"templates":[],"applyOrder":[],"bindings":[],"unresolvedInputs":[],"warnings":[]}
```

Detected managed databases are emitted as Brain `DB` claim templates. Detected S3-compatible object storage is emitted as an `objectstorage.sealos.io/v1` `ObjectStorageBucket` template. The application itself is emitted as `ap:web`, a Brain `AP` claim using `aps-deployment-ingress-go-templating`.

## Key paths
- `skills/brain-github-deploy/SKILL.md` — primary entry point for the Brain deploy workflow
- `skills/brain-github-deploy/config.json` — optional build and runtime overrides
- `skills/brain-github-deploy/scripts/` — scoring, artifact validation, and final output helpers
- `skills/brain-github-deploy/evals/evals.json` — eval prompts and assertions
