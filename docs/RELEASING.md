# Release process

`@dsh-miaowu/dsh` is built as one prebuilt tarball. The GitHub Release carries that tarball and its checksum; the npm channel is unpublished (`@dsh-miaowu/dsh` returns 404 from the registry, checked 2026-12-04). Official fork releases are cut only from annotated `miaowu-v<package-version>` tags on a fork `main` commit; upstream `v*` tags are never reused.

## Upstream update issues

`.github/workflows/upstream-updates.yml` runs daily and opens one
`upstream-update` issue per new release of a bundled Skill suite (any GitHub
release ahead of the pinned manifest commit) or of DeepSeek Harness (any npm
dist-tag outside the plugin's declared range). Each issue includes the sync
checklist. Closing an issue declines that version permanently without reopening
it. Run `pnpm upstream:updates` locally for a dry run.

## Upstream sync factory (skeleton)

`pnpm sync:upstream` is the one-command sync path that sits between an
`upstream-update` issue and a reviewed release:

- `pnpm sync:upstream --dry-run --json` (the default) reads the four pinned
  manifests, compares them with a `--latest` JSON map or the public GitHub
  release API, and reports `current` / `behind` / `ahead` / `diverged` /
  `unavailable` plus the declared DSH range. It writes nothing; network
  failures become `unavailable` instead of throwing.
- `pnpm sync:upstream --apply --upstream-root <dir>` requires a clean working
  tree and the four upstream checkouts, then runs the existing
  `assets:sync:*` chain and `assets:check`. Add `--verify` to run
  `pnpm verify` and `pnpm test:dsh` afterwards.
- The factory never commits, pushes, tags, publishes or calls the paid
  provider. It writes a JSON report with `baseSha`, per-set status, DSH range
  status, step results and a rollback command. The rollback command restores
  tracked files only; untracked files introduced by a sync must be removed
  manually per the report note.
- `pnpm test:sync-upstream` is part of `pnpm verify`; it exercises the pure
  diff/report logic and the apply gates without network or checkouts.

## Fork release state (checked 2026-10-20)

The release pipeline matches this fork's identity:

- `scripts/release-identity.mjs` derives the repository, package name, and tarball prefix from `packages/dsh-plugin/package.json`; `scripts/release.mjs` uses that identity for every string, install path, and User-Agent it emits, and neither script contains an upstream `oh-story-dsh` identity.
- Stable tags are parsed as `miaowu-vX.Y.Z`. `.github/workflows/release.yml` triggers on `miaowu-v*`, and its guards reject any other tag ref.
- The source preflight rejects a tag or commit that lacks `packages/dsh-plugin/src/services/index.ts` and `createDshMiaowuSkillProvider`, or whose commit is not on `main` (it must be an ancestor of `main`, or of `origin/main` in a tag checkout; the `main` tip is the normal case). Upstream release commits and upstream `v*` tags fail before any build starts.
- The upstream-only `recover-v0.1.13.yml` workflow is deleted in this branch. If it still appears on the remote default branch, delete it there before assuming the remote has no such workflow.
- npm is unpublished: `@dsh-miaowu/dsh` returns 404 from the registry. Only the GitHub Release channel exists, and its only release is `v0.1.16`; 0.1.17–0.1.25 are source-only, and `miaowu-v0.1.19` is an annotated tag without a Release asset.

Two repository settings gated the first tag at that time, and must be re-checked before the next release: the Release workflow must be enabled (`gh workflow list`; the API reported `disabled_manually` then), and `main` must be protected — `scripts/release.mjs ci-proof` fails with `publisher requires protected default branch main` otherwise (`gh api repos/zuiyi233/dsh-miaowu/branches/main/protection`). A workflow ID can change when a workflow is deleted and re-created, so confirm the current ID from the Actions UI or the API before enabling it.

## npm Trusted Publishing

Publishing uses npm OpenID Connect (OIDC) Trusted Publishing with provenance and needs no long-lived `NPM_TOKEN` once the package exists. The npm package access settings bind Trusted Publishing to:

- repository: `zuiyi233/dsh-miaowu`
- workflow: `release.yml`
- environment: *(blank)*

npm only lets you configure Trusted Publishing on a package that already exists on the registry, so it cannot serve the first publish. Bootstrap the package once with a granular `NPM_TOKEN` (see below); after that first publication, configure Trusted Publishing and remove the long-lived token. The workflow keeps both paths: when the `NPM_TOKEN` secret is set it publishes with that token, otherwise it falls back to Trusted Publishing.

## One-time npm setup

The npm account used for the first publication must be allowed to publish the public `@dsh-miaowu/dsh` package. Store a granular publish token as the repository secret `NPM_TOKEN`; never commit it or put it in an issue, workflow file, or release note. While no publish credential exists, the `Publish npm package` job fails, `Verify public channels` is skipped because it needs that job, and the run is red; the GitHub Release job does not depend on them.

## Cut a release

1. Update the root and package versions, installation examples, and `CHANGELOG.md`. `release.mjs check` rejects a mismatch between the root version, the plugin version, the tag, and the dated `## [<version>] - YYYY-MM-DD` changelog heading.
2. Run `pnpm verify:release` locally. Keep fresh packaged Chrome E2E runs on both the default DSH `0.2.2-rc.5` line (`pnpm test:dsh`) and the `0.2.3-alpha.3` line (`pnpm test:dsh:alpha`, both included in local `verify:release`); never claim support for a host line from peer ranges or unit tests alone.
3. Merge the release PR into `main` once all four required CI checks pass, then wait for the `main` push CI run on that exact merge commit to pass all four jobs.
4. Create and validate the matching annotated `miaowu-v<version>` tag on that verified commit, then push it:

   ```bash
   git tag -a miaowu-v<version> -m "dsh-miaowu <version>"
   node scripts/release.mjs check --tag miaowu-v<version>
   git push origin miaowu-v<version>
   ```

   The check prints the derived version/tag and the source ref, and fails if the tag, version, changelog, fork source entry, or `main` ancestry do not match. Never reuse an upstream `v*` tag name.

When you publish by hand instead of through the tag workflow, build and pack only after the release commit exists, then compare the tarball's `package/lib/client.js` with `packages/dsh-plugin/lib/client.js`: a pack made before a later fix keeps the old browser bundle even though the version and tag look correct (0.1.19 hit this). Write `SHA256SUMS` as `<hash>  <name>\n` (two spaces, no `*`), because `release.mjs verify-manifest` compares it byte for byte, and re-download the uploaded asset to compare its SHA-256 with the local file.

## What the tag workflow does

A `miaowu-v*` tag push makes `.github/workflows/release.yml`:

1. re-run the full verification suite;
2. pack and inspect a clean installable tarball;
3. verify that the tag, root version, plugin version, and dated changelog heading match, and that the exact source passed the newest `main` CI attempt;
4. upload the tarball, `SHA256SUMS`, and the release manifest to GitHub Releases;
5. publish the identical tarball to npm with provenance through `NPM_TOKEN` when it is set, otherwise through Trusted Publishing.

`RELEASE-MANIFEST.json` records the source commit, tool versions, tarball byte size, SHA-256, and npm SHA-512 `dist.integrity`. Separate CI and promotion proofs bind the CI run/attempt and release run/attempt to that manifest and artifact name so retries never alter the published tarball bytes. Downstream publisher jobs download the exact `artifact-id` from `verify` and compare independent SHA-256 job outputs for the manifest, promotion proof, and CI proof before exposing any write credential, blocking coordinated artifact replacement.

Both channels are append-only:

- **GitHub Releases**: missing assets upload cleanly, byte-identical assets are accepted on retry, and byte mismatches fail the job (`--clobber` is never used and partial releases are never deleted).
- **npm**: unpublished versions publish, matching `dist.integrity` skips cleanly on retry, and integrity mismatches fail. HTTP `401`/`403`/`429`/`5xx` and network errors fail immediately rather than being treated as missing versions.

Right before mutating GitHub or npm, the source gate re-resolves the remote tag, confirms the public `zuiyi233/dsh-miaowu` repository and protected `main` branch, checks ancestry, and re-fetches the selected `CI` run after reading its jobs to guard against concurrent re-run races. Afterward, `verify-public` anonymously downloads the GitHub Release tarball, waits for npm propagation, compares `dist.integrity`, and test-installs the public npm package with `--ignore-scripts`. Until an npm credential is configured, the `npm` job fails and `verify-public` is skipped; the GitHub Release job still publishes.

## Dry-run and failure outcomes

Manual `workflow_dispatch` runs are allowed only on `main`. They execute the
source/CI checks, full verification suite, and artifact build without running
the GitHub or npm publish jobs. Pull requests never receive release write or
OIDC permissions.

Tag builds check all release invariants up front: a stable `miaowu-vX.Y.Z` tag,
matching root and plugin versions, a dated `CHANGELOG.md` heading, ancestry on
`main`, and a green latest-attempt `CI` push run for that exact SHA across all
four required jobs.

If one channel succeeds and the other fails transiently, do not delete or
overwrite the published channel. Fix the transient issue or credential and
re-run the failed workflow: the completed channel verifies byte identity and
skips while the remaining channel finishes. Any moved tag, altered tarball,
changed npm integrity, missing CI job, or superseded CI attempt is a hard stop
that requires investigation rather than overwriting published artifacts.

## Verify the public installation

Wait until npm serves the new version before announcing the release:

```bash
VERSION=<version>
npm view "@dsh-miaowu/dsh@$VERSION" version dist.integrity
npx -y --package pnpm@11.7.0 --package @deepseek-ai/dsh@0.2.2-rc.5 dsh plugin --profile web add "@dsh-miaowu/dsh@$VERSION"
```

Until publication, `npm view "@dsh-miaowu/dsh" version` returns 404; that is the expected unpublished state.

After the default `0.2.2-rc.5` smoke passes, repeat the isolated install and browser check on `@deepseek-ai/dsh@0.2.3-alpha.3`; never mix DSH versions inside a single profile.

The GitHub Release tarball provides a registry-independent install path. The last published asset is `v0.1.16` (a `0.2.1`-line package); future releases use the `miaowu-v` tag prefix:

```bash
# existing prebuilt asset
VERSION=0.1.16
npx -y --package pnpm@11.7.0 --package @deepseek-ai/dsh@0.2.1-rc.5 dsh plugin --profile web add "https://github.com/zuiyi233/dsh-miaowu/releases/download/v$VERSION/dsh-miaowu-dsh-$VERSION.tgz"

# a future release, where <version> matches the miaowu-v tag
npx -y --package pnpm@11.7.0 --package @deepseek-ai/dsh@0.2.2-rc.5 dsh plugin --profile web add "https://github.com/zuiyi233/dsh-miaowu/releases/download/miaowu-v<version>/dsh-miaowu-dsh-<version>.tgz"
```
