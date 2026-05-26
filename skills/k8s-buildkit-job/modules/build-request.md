# Build Request

Read and validate `.sealos/build-request.json`.

## Location

Default path:

```text
<WORK_DIR>/.sealos/build-request.json
```

If missing, stop and ask the caller to run `/brain-github-deploy <repository> <branch>` first.

## Supported Modes

### build-required

If `mode` is `build-required`, require:

- `source.type = "sandbox-context"`
- `source.work_dir`
- `source.github_url`
- `source.repo`
- `source.branch`
- `source.ref`
- `image.target_image`
- `build.context_path`
- `build.dockerfile_path`

Stop if any required field is missing.

This build executor still understands `mode=reuse-image` for older artifacts, but the `brain-github-deploy` GHCR push flow must emit `mode=build-required`; a skipped build cannot satisfy the final deployment image output contract.

## Source Constraint

This MVP only supports sandbox-local build contexts. The sandbox process runs `buildctl`, so it can read files from `source.work_dir` directly and stream them to the temporary BuildKit daemon.

`source.github_url`, `source.repo`, `source.branch`, and `source.ref` are retained for traceability, but the build does not clone from them. Generated files such as `Dockerfile` are expected to be present under `source.work_dir`.

Stop if `source.work_dir` is missing, not absolute, or not readable from the sandbox process.

## Registry Constraint

This MVP supports `ghcr.io` output only.

If `image.target_image` does not start with `ghcr.io/`, stop and explain that other registries need additional auth handling.

## Dockerfile Path Semantics

`build.dockerfile_path` points to a file. BuildKit's `--local dockerfile=` needs the containing directory.

Examples:

```text
Dockerfile              -> --local dockerfile=/workspace
apps/web/Dockerfile     -> --local dockerfile=/workspace/apps/web
```

The generated Job script validates that the file exists before BuildKit starts.
