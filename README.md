# deployer-docs

Receives built documentation artifacts from authorized source repositories and deploys them as subdirectories of the `dtinth/docs` gh-pages branch. Authentication is via GitHub Actions OIDC, federated by [octo-sts](https://github.com/octo-sts/app). No deploy credentials are stored in source repositories.

## Usage from a source repo

```yaml
permissions:
  contents: read
  id-token: write   # required for octo-sts

steps:
  - run: <build docs>
  - uses: actions/upload-artifact@v4
    with:
      name: docs
      path: <build-output-dir>
  - uses: dtinth/deployer-docs@main
    with:
      artifact-name: docs
```

For a PR preview, pass `preview-pr: ${{ github.event.pull_request.number }}`. The site goes to `https://docs-preview.dt.in.th/<subdir>/pr-<N>/` instead of production. Only PRs from branches in the same repo can do this; fork PRs get no OIDC token.

The action exits once the deploy is dispatched. Deploy status appears in this repository's [Actions tab](https://github.com/dtinth/deployer-docs/actions).

## Adding a new source repo

1. Extend the `subject_pattern` regex in [`.github/chainguard/dispatcher.sts.yaml`](./.github/chainguard/dispatcher.sts.yaml) to include the new repo.
2. Add a `case` in [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) mapping the source repo to its `target_repo`, `branch`, and `subdir`.
3. If the source repo is **private**, add `.github/chainguard/deployer-docs.sts.yaml` there:
   ```yaml
   issuer: https://token.actions.githubusercontent.com
   subject_pattern: "repo:dtinth/deployer-docs:ref:refs/heads/main"
   permissions:
     actions: read
   ```
   Public repos do not need this file.

## How it works

1. The source repo builds its docs and uploads them as a GitHub Actions artifact.
2. It calls `dtinth/deployer-docs@main`, which uses octo-sts to mint a short-lived `actions: write` token for this repo, then calls `workflow_dispatch` on `deploy.yml`.
3. `deploy.yml` determines the deploy target from the source repo name, downloads the artifact, mints a `contents: write` token for `dtinth/docs` via octo-sts, and pushes the artifact contents into the target subdirectory of the gh-pages branch.

## Preview server (`server/`)

Serves PR previews at `https://docs-preview.dt.in.th/<subdir>/pr-<N>/`. Each preview is one SQLite archive in an S3-compatible bucket, at `<subdir>/pr-<N>.sqlite`. Text files are stored gzipped and sent as-is to clients that accept gzip.

- `server/upload.ts <site-dir> <subdir> <pr-number>` packs a built site and uploads it. One PUT replaces the whole preview atomically. Sites over 64 MB are rejected.
- `server/main.ts` is the read-only server (image `ghcr.io/dtinth/docs-preview`). It caches whole archives on local disk (bounded, least-recently-used eviction), rechecks each archive's ETag at most every 5 seconds, and sends `X-Robots-Tag: noindex` plus a disallow-all `robots.txt`.

Environment (both scripts): `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, optional `S3_REGION`. Server only: `PORT` (8080), `CACHE_DIR`, `CACHE_MAX_MB` (1024).

Tests: `bun test server`.

`deploy.yml` needs these repository secrets for previews: `PREVIEW_S3_ENDPOINT`, `PREVIEW_S3_ACCESS_KEY_ID`, `PREVIEW_S3_SECRET_ACCESS_KEY`, and optionally `PREVIEW_S3_REGION`. The bucket name (`dtinth-docs`) is set directly in `deploy.yml`, since a secret's value gets masked everywhere it appears in logs.
