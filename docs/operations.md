# Operations

This document is for PolicyChecks service maintainers and production operators. It is not setup guidance for badge users, and it does not describe credentials that users installing the GitHub App should ever receive.

PolicyChecks is a current-state badge and details service. Operational safety depends on keeping GitHub API use narrow, cached, observable, and easy to shut down before GitHub imposes primary or secondary rate limits.

## Cache Policy

The internal badge-result cache defaults to `CACHE_TTL_SECONDS=3600`. This is intentionally conservative because the checked settings are low-volatility repository administration/security settings, not fast-changing CI state.

Public badge, Shields JSON, details JSON, and `info.json` responses use `Cache-Control: public, max-age=300, stale-while-revalidate=300`. This keeps externally visible badge staleness modest while allowing the Worker to serve repeated requests from its longer internal cache when the same isolate remains warm.

Tune cache settings with this policy:

- Increase `CACHE_TTL_SECONDS` before launch traffic grows or before embedding badges in high-traffic READMEs.
- Keep `CACHE_TTL_SECONDS` at least as large as the public `max-age` value, otherwise external clients can revalidate faster than the Worker cache can absorb.
- Use `3600` seconds as the default.
- Consider `21600` seconds for high-traffic public badges if rate-limit logs show repeated cache misses for the same repositories.
- Do not lower below `300` seconds unless actively debugging a badge mapping.

Current limitation: the cache is in-memory per Worker isolate. It is a quota reducer, not durable storage. Cold starts and separate isolates may still call GitHub for the same repository.

## GitHub API Safety Invariants

Marketplace webhook handling must not call GitHub, mutate repository state, or invalidate caches. This is covered by tests in `test/webhook-routes.test.ts`.

Production GitHub REST usage is restricted by `test/github/api-usage-policy.test.ts`. The allowed request surface is intentionally small and does not include repository enumeration, search, GraphQL, pagination helpers, or mutating repository routes.

Cold-cache batch evaluation uses installation lookup, installation-token creation, repository metadata, immutable releases, Actions permissions, community profile, and active default-branch rules. The branch-rules client fetches sequential pages of up to 100 rules until a short or empty page completes the collection; a later-page failure produces an unknown result rather than evaluating an incomplete rule set. The collected rules are shared across rule badges within the batch. Warm-cache badge/details requests should make zero GitHub API calls.

The `coverage-minimum` badge reuses the collected default-branch rules and requires no additional endpoint or permission. It reports a configured threshold, so it follows the same cache policy as other repository settings. It does not fetch coverage reports or contact coverage providers. When investigating `unknown`, distinguish an absent `code_coverage` rule (explained by `details.reason`) from a malformed minimum or failed request (reported in `error`); absence alone does not establish feature availability or a disabled threshold.

## Rate-Limit Logs

The rate limiter emits structured JSON logs through `console.log` for GitHub API activity:

| Event | Meaning | Action |
| --- | --- | --- |
| `github_api_response` | A GitHub API response was observed, including available rate-limit headers. | Normal telemetry. Watch `rate_limit.remaining`, `rate_limit.used`, `route`, and `bucket`. |
| `github_api_throttled` | PolicyChecks delayed a request because minimum spacing or low remaining quota required slowing down. | Warning if sustained. Consider raising `CACHE_TTL_SECONDS`. |
| `github_api_error` | A GitHub API request failed. | Investigate if status is `403`, `429`, or repeated `5xx`. |
| `github_api_circuit_opened` | PolicyChecks stopped making calls for a bucket because rate-limit or secondary-limit signals were observed. | Critical. Stop load tests, raise cache TTL, and inspect recent routes. |

Log fields deliberately avoid tokens and repository coordinates where possible. Route templates such as `GET /repos/{owner}/{repo}/actions/permissions` are safe to log.

## Unattended Monitoring

Launch monitoring is intentionally coarse. PolicyChecks is a free, read-only, current-state badge service; the first useful alert is not "one badge is stale", but "usage or GitHub API pressure is high enough that an operator should look".

The Codex automation named `PolicyChecks Worker monitor` runs daily at 09:00 local time. It smoke-tests the public health and badge/API surfaces, then checks Cloudflare Worker activity when the local automation environment has access to Cloudflare credentials. It should alert only when something deserves maintainer attention, such as a health-check failure, unexpected deployment/configuration failure, any `github_api_circuit_opened` event, repeated GitHub API throttling/errors, rate-limit remaining below `500`, more than `1000` Worker requests in 24 hours, or an unexpected Cloudflare usage/billing warning.

Configure Cloudflare notifications before Marketplace publication:

| Alert | Purpose | Initial guidance |
| --- | --- | --- |
| Cloudflare Budget Alert | Wake up on unexpected usage-based spend. | Use a low dollar threshold that you would not expect a quiet free app to cross. |
| Cloudflare Usage Based Billing notification for Workers | Wake up on a material Worker request-volume increase. | Set the threshold above normal smoke testing and below a level that would surprise you on a dormant app. |
| Cloudflare Status Incident Alert | Distinguish platform incidents from app regressions. | Subscribe to incidents affecting Workers and core CDN/routing. |

If the app grows enough that GitHub API pressure matters, add one of these before relying on manual log review:

1. Logpush or Workers Logs export to an alerting system that can match `github_api_circuit_opened`, `github_api_throttled`, or repeated `github_api_error`.
2. A small application alert sink wired to the rate limiter that sends a single cooldown-limited notification when a circuit opens.
3. Durable shared caching, such as KV or Durable Objects, before reintroducing repository webhooks for cache invalidation.

Do not add high-cardinality metrics containing repository names. Route templates, event names, status codes, rate-limit buckets, and aggregate counts are sufficient.

## Git-Backed Cloudflare Deployment

PolicyChecks should deploy through Cloudflare Workers Builds connected to the GitHub repository. This removes local machines from the production deploy path while keeping deployment independent from public GitHub release notes.

Recommended production setup:

| Setting                  | Value                         |
| ------------------------ | ----------------------------- |
| Git provider             | GitHub                        |
| Production branch        | `main`                        |
| Install command          | `npm ci`                      |
| Validation/build command | `npm run check`               |
| Deploy command           | `npm run deploy`              |
| Preview deploy command   | `npm run deploy:preview`      |
| Wrangler config          | `wrangler.policychecks.jsonc` |

Use `main` as the Cloudflare production branch so internal fixes, dependency maintenance, and Worker-only changes can deploy after they pass review and CI, even when they do not create a user-facing release. Release Please remains responsible for changelog and GitHub release publication; it is not the production deployment gate.

If the Cloudflare dashboard provides only one command field for deployment, use:

```bash
npm run check && npm run deploy
```

Keep runtime secrets in the deployed Worker's Settings > Variables and Secrets, not in Cloudflare build variables. Build variables are for the build environment; the Worker still needs runtime access to its GitHub App credentials and webhook secret after deployment.

Required runtime secrets:

```text
GITHUB_APP_ID
GITHUB_PRIVATE_KEY_BASE64
GITHUB_WEBHOOK_SECRET
```

Optional runtime variables:

```text
CACHE_TTL_SECONDS
GITHUB_API_BASE_URL
GITHUB_API_VERSION
```

Preview deployments are useful for Worker code changes, but avoid making preview URLs part of Marketplace documentation or badge examples. The public service URL should remain `https://policychecks.reponomics.org/`. Preview builds must use `npm run deploy:preview`, not a bare `npx wrangler versions upload`, because this project uses `wrangler.policychecks.jsonc` instead of the default `wrangler.jsonc` filename.

If a stricter promotion gate becomes necessary later, add a protected deploy branch and a manual promotion workflow. Do that only when there is a concrete need; otherwise it makes private maintenance fixes unnecessarily coupled to release mechanics.

## Release Publication and Draft Recovery

The `Release Please` workflow creates a draft release and its tag, archives the release commit, and generates a provenance attestation. The publishing job verifies the archive against the repository, workflow, source ref, and release SHA before attaching `policychecks-<tag>.tar.gz` and `policychecks-<tag>.tar.gz.sigstore.json`, then publishing. Both assets must be attached before publication because immutable releases lock their assets. This workflow publishes source archives; production deployment remains independent.

Publication is safe to retry with the same verified files. While the release is a draft, the job replaces either existing asset using `gh release upload --clobber`. If the release is already published, the job downloads both expected assets and compares their bytes with the verified workflow artifacts. An exact match counts as success without modifying the release. Missing or different published assets fail the job and require investigation; even a regenerated attestation bundle may differ from the original bytes.

### Retry the Original Run

For a transient archive, attestation, upload, or publication failure, open the original `Release Please` run and choose **Re-run failed jobs**, or use:

```bash
gh run rerun RUN_ID --failed --repo reponomics/PolicyChecks
```

This preserves outputs from the successful release-creation job. It handles partial uploads, an upload followed by a failed publication request, and publication that succeeded despite a lost response. Inspect the rerun's result and confirm that the release is published with both assets.

Do not use **Re-run all jobs** or a new manual workflow dispatch as a substitute: Release Please marks the release PR as processed when it creates the draft, so it may no longer return `release_created`, `tag_name`, or `sha`. The dependent jobs then cannot resume that release. Reruns also use the original workflow revision; a fix merged later will not change an older run's behavior. See [GitHub's rerun documentation](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs).

### Recover from Retained Artifacts

If the original run cannot be resumed but its `release-assets` artifact remains available, a maintainer can verify and publish that exact pair manually. First let any automatic publication attempt finish so it cannot race this recovery. Use an authenticated GitHub CLI account with release write access and run the following from a PolicyChecks checkout whose `origin` is `reponomics/PolicyChecks`. Replace the example tag and run ID with the affected release and the original run that produced its artifacts.

The commands run in a subshell that stops on any failure. They resolve the release tag's commit, require the original run to have that same commit, and verify provenance for the normal `main` workflow before changing the draft.

```bash
(
  set -euo pipefail
  REPO=reponomics/PolicyChecks
  TAG=v0.8.0
  RUN_ID=123456789
  SOURCE_REF=refs/heads/main
  RECOVERY_DIR=$(mktemp -d)
  trap 'rm -rf "$RECOVERY_DIR"' EXIT

  git fetch origin "refs/tags/${TAG}:refs/tags/${TAG}"
  RELEASE_SHA=$(git rev-parse "${TAG}^{commit}")
  RUN_SHA=$(gh run view "$RUN_ID" --repo "$REPO" --json headSha --jq '.headSha')
  test "$RUN_SHA" = "$RELEASE_SHA"

  gh run download "$RUN_ID" --repo "$REPO" --name release-assets --dir "$RECOVERY_DIR"
  ARCHIVE="$RECOVERY_DIR/policychecks-${TAG}.tar.gz"
  BUNDLE="${ARCHIVE}.sigstore.json"
  gh attestation verify "$ARCHIVE" \
    --bundle "$BUNDLE" \
    --repo "$REPO" \
    --signer-workflow "$REPO/.github/workflows/release-please.yml" \
    --source-ref "$SOURCE_REF" \
    --source-digest "$RELEASE_SHA"

  IS_DRAFT=$(gh release view "$TAG" --repo "$REPO" --json isDraft --jq '.isDraft')
  test "$IS_DRAFT" = true
  gh release upload "$TAG" "$ARCHIVE" "$BUNDLE" --clobber --repo "$REPO"
  gh release edit "$TAG" --draft=false --repo "$REPO"
  gh release view "$TAG" --repo "$REPO" --json isDraft,url,assets
)
```

If publication fails after uploading, repeat the procedure while the release is still a draft. If it has already been published, the draft check intentionally stops the manual procedure: download the two published assets and compare them with the verified originals, as the workflow does, rather than attempting to replace them. The [GitHub CLI upload documentation](https://cli.github.com/manual/gh_release_upload) describes replacement behavior.

### Missing Artifacts or a Release SHA Mismatch

If the workflow artifact expired but both files were already attached to the draft, download those exact files with `gh release download` into a fresh directory and perform the same provenance verification against the independently resolved release SHA before publishing. Do not substitute a newly generated archive for the attested file: the attestation must verify the exact bytes being uploaded.

The `Check release commit matches this run` failure cannot be fixed by retrying the same job: reruns retain the original `GITHUB_SHA`. If the run and release commits differ, or no valid archive and bundle remain, leave the draft unpublished. Recovery requires a separately reviewed execution at the exact release commit that generates and verifies a new archive and attestation. Simply checking out that commit in a run started from newer `main` does not satisfy the provenance policy. The current workflow has no input for resuming an arbitrary existing draft; arrange that recovery execution explicitly rather than removing the SHA check, moving the tag, or publishing without verified assets.

## Manual Monitoring

During installation testing or operational debugging, run:

```bash
npx wrangler tail -c wrangler.policychecks.jsonc --format pretty
```

For structured filtering, use JSON output if available in the local Wrangler version and filter for `github_api_` events. Example intent:

```bash
npx wrangler tail -c wrangler.policychecks.jsonc --format json | jq 'select(.logs[]?.message[]? | tostring | contains("github_api_"))'
```

Investigate after an unattended alert, or during installation testing, on these conditions:

| Severity | Condition | Response |
| --- | --- | --- |
| Critical | Any `github_api_circuit_opened` with reason `secondary_rate_limit`, `retry_after`, `rate_limited`, or `primary_exhausted`. | Stop tests/traffic, wait for reset, inspect routes and request source. |
| High | Any `github_api_response.rate_limit.remaining < 500`. | Raise `CACHE_TTL_SECONDS`, avoid smoke loops, and check for repeated `info.json` requests. |
| Medium | Sustained `github_api_throttled` events. | Raise cache TTL or reduce caller frequency. |
| Medium | Repeated `github_api_error` with status `403` or `429`. | Treat as rate-limit pressure even before a circuit opens. |

## Webhook Monitoring

PolicyChecks currently accepts webhooks only to satisfy the minimal GitHub Marketplace lifecycle surface for a free listing.

Supported webhook events:

| Event | Actions | Behavior |
| --- | --- | --- |
| `ping` | n/a | Verify the signature and acknowledge the delivery. |
| `marketplace_purchase` | `purchased`, `cancelled` | Verify the signature and acknowledge the delivery. No account state is provisioned or deleted because PolicyChecks does not maintain customer accounts. |

Unsupported webhook events are acknowledged with `ignored: true`. Repository lifecycle and repository settings webhooks are intentionally disabled for launch.

Successful webhook deliveries are visible in Cloudflare request logs and GitHub's webhook delivery UI. Do not log payloads, signatures, tokens, installation IDs, account IDs, repository IDs, repository names, or Marketplace purchaser details.

Webhook volume abuse should be controlled at the Cloudflare edge, not with in-process per-isolate counters. The webhook handler must stay cheap and side-effect free: cap request bodies, verify the GitHub HMAC before parsing JSON, avoid GitHub API calls, and avoid state mutation. Configure a Cloudflare WAF or rate-limiting rule for abusive `POST /github/webhook` traffic if public traffic makes request volume a concern.

## Reintroducing Repository Webhooks

Repository webhook cache invalidation is intentionally retired for Marketplace launch. Reintroduce it only if all of these become true:

- GitHub API telemetry shows meaningful rate-limit pressure or repeated cold-cache misses.
- A durable shared cache is in place, or the team accepts that per-isolate in-memory invalidation is only best effort.
- The privacy policy is updated to describe repository webhook payload receipt.

The narrow event set to reconsider is:

- `installation`
- `installation_repositories`
- `repository`
- `repository_ruleset`

The reintroduced processor must still verify signatures before parsing, avoid GitHub API calls during webhook handling, avoid payload logging, and invalidate only cache entries for affected repositories.

## Credential Storage

Production credentials are Cloudflare Worker secrets, backed by the operator's credentials manager and the GitHub App settings UI. Do not put credential values or webhook secrets in `.env.example`, committed Markdown files, GitHub Actions variables, or repository files.

Badge users and GitHub App installers do not need access to these credentials. The private key and webhook secret belong to the hosted PolicyChecks GitHub App and are only for the maintainers operating the service.

Required deployed secrets:

```text
GITHUB_APP_ID
GITHUB_PRIVATE_KEY_BASE64
GITHUB_WEBHOOK_SECRET
```

`.env.example` documents the runtime configuration shape with blank credential placeholders and non-secret local defaults. Copy it to the ignored `.env` file only when authenticated local development is needed, then populate `.env` from the operator's credentials manager.

`GITHUB_PRIVATE_KEY` is supported for local development, but `GITHUB_PRIVATE_KEY_BASE64` is preferred because it avoids newline transport issues both locally and in Cloudflare. Local `.env` files are ignored and optional. They should only be populated from the operator's credentials manager when a maintainer intentionally needs to exercise authenticated GitHub paths locally. Ordinary tests and `npm run dev:fixtures` do not require GitHub credentials.
