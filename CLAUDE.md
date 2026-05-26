# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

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
  └→ write-brain-crossplane-ap.mjs (Phase 5: image → Brain AP claim)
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
Preflight → Assess → Dockerfile → Build Context → Build & Push → Brain Crossplane → Finish
```

The skill expects Brain to supply three inputs: `Repository`, `branch`, and a GitHub token through `GITHUB_TOKEN` or equivalent caller injection. The token is used for GHCR push credentials and must never be printed, logged, or written to artifacts.

The current sandbox skill always writes `mode=build-required` and expects the `k8s-buildkit-job` sibling skill to push a tagged `ghcr.io/<owner>/<repo>:<tag>` image. It does not perform Sealos auth, direct deploy, rollout verification, or in-place update mode.

Artifacts are tracked in `.sealos/analysis.json`, `.sealos/build-request.json`, `.sealos/build-result.json`, `.sealos/crossplane/ap.yaml`, `.sealos/deployment-output.json`, and `.sealos/delivery-manifest.json`.

The final Brain-visible response must be exactly the compact deployment output JSON:

```json
{"status":"succeeded","image":"ghcr.io/owner/repo:tag","message":"Deployment image pushed to GHCR","error":null}
```

## Key paths
- `skills/brain-github-deploy/SKILL.md` — primary entry point for the Brain deploy workflow
- `skills/brain-github-deploy/config.json` — optional build and runtime overrides
- `skills/brain-github-deploy/scripts/` — scoring, artifact validation, and final output helpers
- `skills/brain-github-deploy/evals/evals.json` — eval prompts and assertions
