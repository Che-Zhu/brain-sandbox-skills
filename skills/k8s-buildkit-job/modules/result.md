# Result

Write `.sealos/build-result.json` after every run.

## Path

```text
<WORK_DIR>/.sealos/build-result.json
```

## Success

Before writing a successful result, verify the pushed container package is public:

```bash
node "$SKILL_DIR/scripts/ensure-ghcr-public.mjs" \
  --image "$TARGET_IMAGE"
```

If the package is private, internal, missing, or cannot be checked through GitHub's public package endpoint, write a failed result with `--error-phase push` and an actionable message. Do not return success for a non-public GHCR package.

For a successful build:

```bash
node "$SKILL_DIR/scripts/write-result.mjs" \
  --request "$WORK_DIR/.sealos/build-request.json" \
  --out "$WORK_DIR/.sealos/build-result.json" \
  --status succeeded \
  --namespace "$NAMESPACE" \
  --job "$JOB_NAME" \
  --pod "$POD_NAME" \
  --log-file "$LOG_FILE"
```

## Failure

For a failed build:

```bash
node "$SKILL_DIR/scripts/write-result.mjs" \
  --request "$WORK_DIR/.sealos/build-request.json" \
  --out "$WORK_DIR/.sealos/build-result.json" \
  --status failed \
  --namespace "$NAMESPACE" \
  --job "$JOB_NAME" \
  --pod "$POD_NAME" \
  --log-file "$LOG_FILE" \
  --error-phase buildkit \
  --error-message "BuildKit build failed; see logs.local_file"
```

## Skipped

`status=skipped` is retained only for legacy `mode=reuse-image` artifacts. Do not use it for the `brain-github-deploy` GHCR push flow, because the final output contract requires a successfully pushed `ghcr.io` image.

## Final Response

Report:

- status
- image ref
- `build-result.json` path
- log file path
- BuildKit daemon Job and Pod names when applicable

Do not include secrets.

## Cleanup

After writing `build-result.json` and saving logs, delete the temporary Service and Job unless debugging requires keeping them:

```bash
kubectl delete service "$SERVICE_NAME" -n "$NAMESPACE" --ignore-not-found
kubectl delete job "$JOB_NAME" -n "$NAMESPACE" --ignore-not-found
```
