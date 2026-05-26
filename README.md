# Brain Sandbox Skills

Build Brain GitHub deployment artifacts from a sandboxed AI agent.

Brain Sandbox Skills is a `skills.sh` skill pack centered on `brain-github-deploy` for Brain sandbox environments. This is a Brain-only internal skill: the real caller is Brain, not an end user typing a command. It helps Brain inspect a GitHub repository branch, prepare missing deployment artifacts, push a deployment image to GHCR, and emit a Brain Crossplane AP manifest that Brain can reconcile into Sealos/Kubernetes resources.

## Install

Install Brain Sandbox Skills:

```bash
npx skills add Che-Zhu/brain-sandbox-skills
```

## How Setup Works

Brain invokes `brain-github-deploy` with a GitHub repository branch and a GitHub token available as `GITHUB_TOKEN` with permission to push GHCR packages.

During the deploy flow, Brain Sandbox Skills will:

- check whether tools such as `git`, `kubectl`, and `buildctl` are available
- assess whether the repository looks like a deployable web service
- generate or reuse a Dockerfile
- build and push a tagged image to `ghcr.io/<owner>/<repo>:<tag>`
- write a Brain AP claim at `.sealos/crossplane/ap.yaml`

The skill must not print, log, or persist the GitHub token.

## What `brain-github-deploy` Handles

On a typical run, the agent will:

1. Assess the project structure and runtime needs.
2. Prepare Docker build inputs.
3. Run a sandbox BuildKit job.
4. Push the deployment image to GHCR.
5. Generate a Brain Crossplane AP manifest, including a compact final output.

The final response is a single JSON object:

```json
{"status":"succeeded","image":"ghcr.io/owner/repo:tag","message":"Deployment image pushed to GHCR","error":null}
```

This skill does not perform Sealos auth, apply the Brain AP claim, mutate Sealos app resources directly, or verify rollout. Brain owns applying and observing the generated AP.

## Repository

[`skills/`](skills) contains `brain-github-deploy` and the supporting skills it uses during the image preparation flow.

## License

MIT
