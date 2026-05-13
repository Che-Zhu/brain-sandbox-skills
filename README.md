# Seakills

Deploy projects to [Sealos Cloud](https://gzg.sealos.run) from your AI agent.

Seakills is a `skills.sh` skill pack centered on `/sealos-deploy`. It helps an agent inspect a GitHub repository branch, prepare missing deployment artifacts, and push a deployment image to GHCR for Sealos Cloud.

## Quick Start

Install Seakills:

```bash
npx skills add labring/seakills
```

Then run:

```text
/sealos-deploy <repository> <branch>
```

Examples:

```text
/sealos-deploy labring-sigs/kite main
/sealos-deploy https://github.com/labring-sigs/kite main
```

## How Setup Works

You need a `skills.sh` compatible AI agent, a GitHub repository branch, and a GitHub token available as `GITHUB_TOKEN` with permission to push GHCR packages.

During the deploy flow, Seakills will:

- check whether tools such as `git`, `kubectl`, and `buildctl` are available
- assess whether the repository looks like a deployable web service
- generate or reuse a Dockerfile
- build and push a tagged image to `ghcr.io/<owner>/<repo>:<tag>`

The skill must not print, log, or persist the GitHub token.

## What `/sealos-deploy` Handles

On a typical run, the agent will:

1. Assess the project structure and runtime needs.
2. Prepare Docker build inputs.
3. Run a sandbox BuildKit job.
4. Push the deployment image to GHCR.
5. Generate Sealos artifacts, including a compact final output.

The final response is a single JSON object:

```json
{"status":"succeeded","image":"ghcr.io/owner/repo:tag","message":"Deployment image pushed to GHCR","error":null}
```

This skill does not perform Sealos auth, mutate Sealos app resources, or verify rollout.

## Repository

[`skills/`](skills) contains `/sealos-deploy` and the supporting skills it uses during the image preparation flow.

The landing site source now lives in [zjy365/seakills-site](https://github.com/zjy365/seakills-site).

## License

MIT
