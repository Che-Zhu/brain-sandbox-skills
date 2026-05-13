# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Project Is

Seakills is a skills repository for Sealos Cloud in the `skills.sh` ecosystem. This repo contains the skills pack plus supporting helper scripts and eval fixtures. The landing site now lives in the separate `zjy365/seakills-site` repository.

## Commands

This repo does not have a single top-level app build.

- Most work happens directly under `skills/**`
- Run helper scripts with `node <path-to-script>.mjs`
- Keep `skills/sealos-deploy/evals/` in sync when skill behavior changes

## Architecture

### Skill dependency graph
```text
sealos-deploy (user entry point: /sealos-deploy)
  ├→ cloud-native-readiness   (Phase 1: score 0-12)
  ├→ dockerfile-skill         (Phase 2: generate Dockerfile)
  ├→ k8s-buildkit-job         (Phase 4: BuildKit build and GHCR push)
  └→ docker-to-sealos         (Phase 5: image → Sealos template)
```

### Skill module pattern
Each skill follows the same structure:
- `SKILL.md` — entry point with YAML frontmatter (name, version, allowed-tools, compatibility)
- `modules/*.md` — phased execution logic (preflight, assess, generate, build, deploy)
- `scripts/*.mjs` — Node.js executables (scoring, artifact validation, build, final output)
- `knowledge/*.md` — error patterns, best practices, scoring criteria
- `config.json` — runtime config (OAuth, regions)

Skills reference paths with `<SKILL_DIR>` for self and `<SKILL_DIR>/../other-skill/` for siblings.

### Deployment pipeline (sealos-deploy)
```text
Preflight → Assess → Dockerfile → Build Context → Build & Push → Template → Finish
```

The skill expects three inputs: `Repository`, `branch`, and a GitHub token supplied through `GITHUB_TOKEN` or equivalent caller injection. The token is used for GHCR push credentials and must never be printed, logged, or written to artifacts.

The current sandbox skill always writes `mode=build-required` and expects the `k8s-buildkit-job` sibling skill to push a tagged `ghcr.io/<owner>/<repo>:<tag>` image. It does not perform Sealos auth, direct deploy, rollout verification, or in-place update mode.

Artifacts are tracked in `.sealos/analysis.json`, `.sealos/build-request.json`, `.sealos/build-result.json`, `.sealos/template/index.yaml`, `.sealos/deployment-output.json`, and `.sealos/delivery-manifest.json`.

The final user-visible response must be exactly the compact deployment output JSON:

```json
{"status":"succeeded","image":"ghcr.io/owner/repo:tag","message":"Deployment image pushed to GHCR","error":null}
```

## Key paths
- `skills/sealos-deploy/SKILL.md` — primary entry point for the deploy workflow
- `skills/sealos-deploy/config.json` — optional build and runtime overrides
- `skills/sealos-deploy/scripts/` — scoring, artifact validation, and final output helpers
- `skills/sealos-deploy/evals/evals.json` — eval prompts and assertions
