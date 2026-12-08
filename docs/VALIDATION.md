# Validation

Current source: `@dsh-miaowu/dsh` 0.1.25 on DeepSeek Harness `0.2.2-rc.5` (default) and `0.2.3-alpha.4` (alpha), post upstream v0.1.31 merge. Publication status (2026-12-04): 0.1.25 is source-only; `miaowu-v0.1.19` (commit `80bfd19`) is the newest tagged source and `v0.1.16` remains the last published prebuilt asset, and `@dsh-miaowu/dsh` is unpublished on npm. The `上游 0.1.25`–`上游 0.1.31` evidence below is the upstream release line this fork bundles, not a fork publication record; record the fork's own 0.1.25 acceptance here when the release is cut. The 0.1.18 and 0.1.17 evidence further down is inherited from the upstream release-candidate line; see [Fork distribution audit](#fork-distribution-audit-2026-10-20).

## 上游 0.1.31 merge evidence

0.1.31 syncs Oh Story `0.13.2` (`e0b7f2d7ec55`, `agents_version` 47) and adapts to DeepSeek Harness `0.2.3-alpha.4`: the Host model catalog moved to the `models/catalog` Remote (the smoke picks the endpoint by version), `--dsh-composer-height` is now registered and reset inside the composer seat and transcript (the workbench reads its own seat measurement and drops it when the seat is not laid out), and plugin tools declare `environment: "independent"` while write gates skip host-file checks for environment-bound calls. Drama Skills `0.14.0`, NovelToGame `0.9.0`, and video-recap-skills `0.9.0` remain the latest releases; the compatibility range is unchanged.

### Local evidence

- Upstream parity: Oh Story `0.13.2` (`e0b7f2d7ec55`, 14 Skills, 7 Roles, `agents_version` 47, 229 synced files; the new `story-setup` Codex/OpenCode deploy generators stay excluded); Drama Skills `0.14.0` (`028d8698c5ce`); NovelToGame `0.9.0` (`48328cd756cd`); video-recap-skills `0.9.0` (`94994e217078`).
- On 2026-12-08, `pnpm verify` passed on the merged tree: lint (`--max-warnings=0`), typecheck + lint typecheck, 5/5 parity checks (including the fork's own `check-dsh-miaowu-parity`), DSH boundary, the release/upstream/sync-upstream/eval/eval-model/perf suites, 1332 unit/contract tests across 113 files, and build (browser bundle 505,236 bytes, under the 600,000-byte budget).
- The packaged Chrome smoke is **not green on this Windows machine**, and the failure predates this merge: `pnpm test:dsh` (`0.2.2-rc.5`) and `pnpm test:dsh:alpha` (`0.2.3-alpha.4`) both stop at the first-run drama canvas assertion with identical geometry (`viewport=[280,660,1433,855]`, only story cards framed). The same smoke on the pre-merge commit `425ede2`, run in a clean worktree, fails identically, so the merge did not introduce it. A DOM probe shows the short-drama scroll grid resolving to three rows (`44px / 411px / 369px`) while the plugin declares two (toolbar + content), squeezing the drama editor to 369px and the canvas viewport to 195px; the cause is still open and tracked separately from upstream syncs.

## 上游 0.1.30 release evidence

0.1.30 syncs Oh Story `0.13.1` (`545d022adfe0`, `agents_version` 47) and Drama Skills `0.14.0` (`028d8698c5ce`, #162). NovelToGame `0.9.0`, video-recap-skills `0.9.0`, and DeepSeek Harness (`0.2.2-rc.5` default / `0.2.3-alpha.3` alpha) remain on their latest published releases.

### Local evidence

- Upstream parity: Oh Story `0.13.1` (`545d022adfe0`, 14 Skills, 7 Roles, `agents_version` 47, including `validate_long_output.js`, `validate-short-output.js`, and `recall_short_benchmark.js`); Drama Skills `0.14.0` (`028d8698c5ce`, 12 Skills, 9 compiled scripts, including `kling-4.0.md`, `magi-2.md`, and `edit_tool.py check --plan-only`); NovelToGame `0.9.0` (`48328cd756cd`, 5 Skills, no bundled examples); video-recap-skills `0.9.0` (`94994e217078`, `video-recap` + `video-reference`).
- On 2026-12-04, `pnpm verify`, `pnpm test:dsh` (`0.2.2-rc.5`), `pnpm test:dsh:alpha` (`0.2.3-alpha.3`), `node scripts/release.mjs check --tag v0.1.30`, and `pnpm upstream:updates` all passed: lint (`--max-warnings=0`), typecheck, 4/4 parity checks, DSH boundary (99 non-plugin files), release/upstream tests (18/18), 366 unit/contract tests across 40 files, build, and packaged real-Chrome E2E on both DSH `0.2.2-rc.5` and `0.2.3-alpha.3` (`ok: true` on both, including `roleToolE2e: true`, `atomicCasWriters: 20`, `compactViewport: 500`, and `mixedStaticComposition: true`).

### Release gates

- **Local aggregate acceptance:** passed 2026-12-04 (`pnpm verify`, `pnpm test:dsh` on `0.2.2-rc.5`, `pnpm test:dsh:alpha` on `0.2.3-alpha.3`, `node scripts/release.mjs check --tag v0.1.30`, `pnpm upstream:updates`).

## 上游 0.1.29 release evidence

0.1.29 syncs Oh Story `0.13.0` (`848d48f36bae`, `agents_version` 47) and video-recap-skills `0.9.0` (`94994e217078`), adds DeepSeek Harness `0.2.3-alpha.3` support (React 19, Cordis `4.2-alpha`, Schemastery `3.20-alpha`, `apply_patch`, `webserver/request` isolated-origin game preview, and right-sidebar narrow-canvas viewport fitting), drops legacy `<0.2.2-rc.5` compatibility paths, and ships creator-first UI/UX improvements across all four workbenches.

### Local evidence

- Upstream parity: Oh Story `0.13.0` (`848d48f36bae`, 14 Skills, 7 Roles, `agents_version` 47); Drama Skills `0.13.0` (`7fed9dfcd33c`, 12 Skills, 9 compiled scripts); NovelToGame `0.9.0` (`48328cd756cd`, 5 Skills, no bundled examples); video-recap-skills `0.9.0` (`94994e217078`, `video-recap` + `video-reference`, including `plan.py` and `references/long-form.md`).
- On 2026-11-28, `pnpm verify:release` (`pnpm verify` + `pnpm test:dsh` on `0.2.2-rc.5` + `pnpm test:dsh:alpha` on `0.2.3-alpha.3`) and `node scripts/release.mjs check --tag v0.1.29` all passed: lint (`--max-warnings=0`), typecheck, 4/4 parity checks, DSH boundary (96 non-plugin files), release/upstream tests (18/18), 366 unit/contract tests across 40 files, build, and packaged real-Chrome E2E on both DSH `0.2.2-rc.5` and `0.2.3-alpha.3` (`ok: true` on both, including two-step conflict overwrite confirmation, isolated-origin game preview CSP + `localStorage` quick-save, WelcomeGuide + Plugins config switch, compact 500px layout, and 20-writer atomic CAS).

### Release gates

- **Local aggregate acceptance:** passed 2026-11-28 (`pnpm verify`, `pnpm test:dsh` on `0.2.2-rc.5`, `pnpm test:dsh:alpha` on `0.2.3-alpha.3`, `node scripts/release.mjs check --tag v0.1.29`).

## 上游 0.1.28 release evidence

0.1.28 syncs Oh Story 0.11.0, Drama Skills 0.13.0, and video-recap-skills 0.8.0 (NovelToGame 0.9.0 stays pinned), moves the default host to DeepSeek Harness `0.2.2-rc.5`, adopts DSH `0.2.2-rc.5` `connection.fetch.register`, `conversation.hero.frame`, and static `lib/workbench.css` delivery (while preserving `0.2.0-rc.2` fallback parity), hardens workspace/preview security, and adds creator UX upgrades across all four workbenches.

### Local evidence

- Upstream parity: Oh Story 0.11.0 (`e5a8b98657c0`, 14 Skills, 7 Roles, `agents_version` 45); Drama Skills 0.13.0 (`7fed9dfcd33c`, 12 Skills, 9 compiled scripts); NovelToGame 0.9.0 (`48328cd756cd`, 5 Skills, no bundled examples); video-recap-skills 0.8.0 (`4ae6380a6a5a`, `video-recap` + `video-reference`).
- DSH `0.2.2-rc.5` architecture & bundle budget: `/api/oh-story/*` mounts on `connection.fetch.register` (`POST` save, `connection.admit` trust delegation, `ETag`/`304` + `no-cache` on unversioned CSS, `503` on empty CSS); `WelcomeGuide` renders via `conversation.hero.frame` (with zero-observer fallback on `<0.2.2-rc.2`); static `packages/dsh-plugin/lib/workbench.css` (~151 KB) removes all `?inline` CSS from `packages/dsh-plugin/lib/client.js` (~275 KB, down ~27% from 379 KB).
- On 2026-11-22, `pnpm verify` + `pnpm test:dsh` (`0.2.2-rc.5`) + `pnpm test:dsh:rc` (`0.2.0-rc.2`) + `node scripts/release.mjs check --tag v0.1.28` all passed: lint (`--max-warnings=0`), typecheck, 4/4 parity checks, DSH boundary (94 non-plugin files), release/upstream tests (18/18), 364 unit/contract tests across 40 files, build, and packaged Chrome E2E on both DSH `0.2.2-rc.5` and `0.2.0-rc.2` (`ok: true` on both).

### Release gates

- **Local aggregate acceptance:** passed 2026-11-22 (`pnpm verify`, `pnpm test:dsh` on `0.2.2-rc.5`, `pnpm test:dsh:rc` on `0.2.0-rc.2`, `node scripts/release.mjs check --tag v0.1.28`).
- **Paid provider:** passed 2026-11-22. `pnpm test:dsh:real` ran packed `@oh-story/dsh` on DSH `0.2.2-rc.5` with `deepseek-official/deepseek-flash`: `{"ok":true,"dshVersion":"0.2.2-rc.5","provider":"deepseek-official","model":"deepseek-flash","skills":["story-review","short-drama-review"],"roleCalls":4,"successfulRoles":2,"durableSessionEvents":{"story":178,"drama":92},"projectUnchanged":true}`. The operator-authorized credential was injected in-memory from Railway and never printed, written to disk, or logged.

## 上游 0.1.27 release evidence

- Workbench settings keep one shared visibility snapshot per workspace across Session A/B/A navigation; browser storage persists it across reloads. Tests cover canonical ordering, malformed data, blocked storage, stable snapshots, last-tab protection and visible-tab keyboard traversal. Hidden tabs do not disable Skills, delete files or cancel production.
- Drama Skills 0.12.1 (`37232f6d22e174c36e321d2e3a1a3ae871e7d602`) bundles 12 Skills and passes all 7 scripted-Skill selftests. The upstream EP001 fixture contents are unchanged from 0.12.0; provenance advances with the pin. No additional project migration is introduced.
- This release includes the previously merged welcome-guide controls from #129: persistent dismissal and host plugin configuration, with the conversation-mode Skill boundary stated explicitly.
- On 2026-11-17, `pnpm verify:release` passed: lint, typecheck, asset parity, DSH boundary, release/upstream tests, 270 unit/contract tests across 36 files, build, and packaged Chrome on DSH `0.2.2-rc.1`, `0.2.0-rc.2` and `0.2.2-rc.3`. Each browser run reported `ok: true`, `workbenchTabs: per-workspace-hide-restore-persist` and `roleToolE2e: true` with the local fixture provider.
- Browser scenarios exercise hiding the active tab, last-tab protection, Escape/focus return, 500px dialog bounds, official UI creation of Session B, A/B/A preference sharing, reload persistence, workspace isolation and restoring all tabs without reviving a stale selection. Blank Sessions are identified through their mounted conversation ID and selected tree row, not a non-existent hierarchy header. The settings screenshot was visually inspected.
- No paid provider run was performed for this release.

## 上游 0.1.26 release evidence

0.1.26 syncs all four upstream Skill sets — Drama Skills 0.12.0, NovelToGame 0.9.0, Oh Story 0.10.5 and video-recap-skills 0.7.1 — moves the 0.2.2 trial line to DSH `0.2.2-rc.3` (the npm `next`), and consolidates shared path, canvas and synchronization modules while removing dead host-side QA code.

### Local evidence

- Oh Story 0.10.5 (`41a9b6c855d7`), 14 Skills, 7 Roles and `agents_version` 44; Drama Skills 0.12.0 (`047ae8625021`), 12 Skills with all 7 scripted-Skill selftests passing and `EP001` demo fixtures synced; NovelToGame 0.9.0 (`48328cd756cd`), 5 Skills with no bundled examples; video-recap-skills 0.7.1 (`36df69fe9e70`), `video-recap` + `video-reference`. All four were synced from clean checkouts of the release tags.
- Drama 0.12.0 contract adaptations: `drama-adapters.ts` points all five bundled adapters at `short-drama-produce/references/builtin-providers.md`, narrows `minimax-h3` required environment variables to `MINIMAX_API_KEY` and `MINIMAX_VIDEO_MODEL`, and reflects the built-in `seedance`/`minimax-h3` default admission of `reference_audio` alongside explicit `reference_roles` on custom external configs; `drama-production.ts` reads `### 首帧提示词` with a `### 冻结关键帧提示词` fallback, supports `开场画面`/`动作过程` and `GROUP-*` headings, and avoids misclassifying `造型状态`; `short-drama-edit` and composition prompts match 0.12.0 `GROUP-*` accounting and same-aspect-ratio auto-scaling.
- NovelToGame 0.9.0 graybox cold-start playtesting is mapped to the same DSH subagent boundary as `game-qa` Round 1; `video-project.ts` surfaces `promo_copy.json`, `sfx_plan.json`, `original_subtitles.json` and `narration_lint.json`.
- Between DSH `0.2.2-rc.1` and `0.2.2-rc.3`, the client UI, store and skill peer declarations are unchanged, and `dsh-subagent` and `dsh-tools` preserve compatibility with the dual-shape activation and hook contracts. `check-dsh-boundary.ts` now scans all 72 non-plugin files recursively, `native-dsh-smoke.ts` verifies game-preview inline-script blocking via `securitypolicyviolation`, and short-drama canvas asset cards size cleanly for two-line Chinese copy without clipping. Showcase screenshots in `docs/images/` were refreshed from packaged `@oh-story/dsh` 0.1.26 running in official DSH `0.2.2-rc.1` Web.
- On 2026-11-15, `pnpm verify:release` passed with the four upstream release checkouts: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 251 unit/contract tests across 34 files, and the build. Packaged Chrome on DSH `0.2.2-rc.1`, `0.2.0-rc.2` and `0.2.2-rc.3` returned `"ok": true`; a separate packaged Chrome run on `0.2.1-rc.5` also returned `"ok": true`.

### Release gates

- **Local aggregate acceptance:** passed 2026-11-15.
- **Paid provider:** not rerun. Default host (`0.2.2-rc.1`), `oh_story_role` activation and review-chain hooks are unchanged from the 0.1.25 paid run below.
- **New-user audit:** not rerun.

## 上游 0.1.25 release evidence

0.1.25 follows two breaking upstream releases, video-recap-skills 0.7.0 and NovelToGame 0.8.0, and moves the default and development host to DSH `0.2.2-rc.1`. Oh Story 0.10.3 and Drama Skills 0.11.2 keep the pins from 0.1.24.

### Local evidence

- video-recap 0.7.0 (`fc40ffd3f235`) bundles exactly `video-recap` and `video-reference`, both user-invocable; parity requires the merged pipeline scripts under `skills/video-recap/scripts/` and still keeps the 审片台 dashboard out. NovelToGame 0.8.0 (`270a603c9035`) bundles 5 Skills.
- Every plugin read of a video artifact (fields of `recap_run_manifest.json`, `assembly_manifest.json`, `narration.json`, `clip_plan_validated.json`, `visual_audio_board.json`, `recap_story_plan.json`, and the source, edited and final output paths) was checked against the 0.7.0 writers and still holds. `narration_review.md` is no longer listed; `packaging_plan.json` and `shot_review.json` are.
- DSH `0.2.2-rc.2` changed two host contracts the plugin relies on. Subagent activation now reads `parent`, `prompt` and `maxDepth` from the spec itself; `oh_story_role` sends both shapes, and a scratch copy typechecked against rc.2 fails before the fix and passes after it. The conversation scroll container now sits inside the `conversation.hero.frame` slot; the welcome guide and workbench lookups use a descendant combinator. The packaged smoke's module-boundary regex also accepts rc.2's template-literal module ids.
- On 2026-11-12, `pnpm verify:release` passed in a clean clone of the candidate (`1e7fc31`) with the four upstream release checkouts: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 251 unit/contract tests, and the build. Packaged Chrome on DSH `0.2.2-rc.1`, `0.2.0-rc.2` and `0.2.2-rc.2` returned `"ok": true`; a separate packaged Chrome run on `0.2.1-rc.5` also returned `"ok": true`.

### Release gates

- **Local aggregate acceptance:** passed 2026-11-12.
- **Paid provider:** passed 2026-11-12 on DSH `0.2.2-rc.1` and `0.2.2-rc.2` with `deepseek-official/deepseek-flash` (candidate `5136557`, which carries the same server code and Role fix as `1e7fc31`): both runs made 2 Role calls with both required Roles successful and non-empty, durable events 116/86 and 118/72, and project digests unchanged. The operator-authorized credential was read from a 0600 temporary file, deleted after the runs, and never appeared in logs; the shared account balance dropped 0.85 CNY. The runs cover the review chain, not the video or game pipelines.
- **New-user audit:** not rerun.

## 0.1.24 release evidence

- Oh Story 0.10.3 bundles 14 Skills and 7 Roles with `agents_version` 42. Drama Skills 0.11.2 bundles 12 Skills and passes all 7 upstream selftests. NovelToGame 0.7.1 bundles 7 Skills. Asset parity also verifies the video-recap 0.6.2 pin.
- `pnpm verify:release` passed on 2026-11-08, including 251 plugin tests and packaged Chrome on DSH `0.2.1-rc.5`, `0.2.0-rc.2` and `0.2.2-rc.1`. Each run reported `ok: true` and `roleToolE2e: true` with the local fixture provider. The tarball checks include the new cross-book recall and short-drama reconstruction references.

## 0.1.23 release evidence

0.1.23 syncs NovelToGame 0.7.0 without bundling upstream examples, moves the trial line to DSH `0.2.2-rc.1`, and carries the workbench redesign merged in #104. The default host, Oh Story 0.10.0, Drama Skills 0.10.2 and video-recap 0.6.2 are unchanged from 0.1.22.

### Local evidence

- NovelToGame 0.7.0 (`b06f4b3b4f33`), 7 Skills, synced from a clean clone of the release tag; parity requires no `examples/` path in the manifest. The bundled NovelToGame directory is about 244 KB, and the packed tarball is 2.8 MB.
- The example preview route, project `source` field, `PINNED` verification binding, welcome-card entry and project-list group are removed; unit tests no longer construct example projects.
- The packaged smoke now asserts that the tarball has no `lib/novel-to-game/examples/`, that the first-launch guide and an empty Game Studio offer no example, that the retired example route serves nothing, and that the workspace reports only workspace games. Project switching, quick save/load through the sandboxed preview's `localStorage`, iframe preservation, fullscreen, the 500px layout and novel/game switching run against a second test-only workspace game (`smoke-game-alt`).
- A scratch copy with dependencies on `0.2.2-rc.1`, Cordis `4.1.0`, Schemastery `3.19.0` and Cordis plugins `1.1.0` passed typecheck, 250 unit tests, 7 real-Cordis contract tests, the DSH boundary and the build.
- On 2026-11-05, `pnpm verify:release` passed in a clean clone of the candidate (`672629a`) with the upstream release checkouts: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 250 unit/contract tests, and the build. Packaged Chrome on DSH `0.2.1-rc.5`, `0.2.0-rc.2` and `0.2.2-rc.1` returned `"ok": true` with `gameSaveRestore: true`.

### Release gates

- **Local aggregate acceptance:** passed 2026-11-05.
- **Paid provider:** not rerun. The Oh Story and Drama Skills, their bridges and the default host are unchanged since the 0.1.22 run on `0.2.1-rc.5` below; the paid run does not exercise the game pipeline.
- **New-user audit:** not rerun.

## 0.1.22 release evidence

0.1.22 syncs Oh Story 0.10.0 and Drama Skills 0.10.2 and moves the trial line to DSH `0.2.2-alpha.3`. The default host stays `0.2.1-rc.5`; NovelToGame 0.6.1 and video-recap 0.6.2 keep their pins.

### Local evidence

- Oh Story 0.10.0 (`95c698a73a71`), 14 Skills, 7 Roles and `agents_version` 39; Drama Skills 0.10.2 (`c8f90a79032d`), 12 Skills with 7 passing selftests including the new `short-drama-breakdown`. Both were synced from clean clones of the release tags.
- Every upstream file, command and step the DSH bridge, native hooks and Role code cite was checked against 0.10.0. `references/author-memory-maintenance.md` was merged upstream into `references/author-memory.md`, and the author-memory bridge now points there. The upstream `story_hook_core.js` is unchanged, so the native outline gate still mirrors it.
- The Markdown preview now hides HTML comments outside code; a new unit test covers 0.10.0's `<!-- L1-01 -->` heading anchors, template comments and preserved code.
- A scratch copy with dependencies on `0.2.2-alpha.3`, Cordis `4.0.6-alpha.2` and Schemastery `3.18.6-alpha.2` passed typecheck, 199 unit tests, 7 real-Cordis contract tests, the DSH boundary and the build.
- On 2026-11-03, `pnpm verify:release` passed in a clean clone of the candidate (`970389a`) with the upstream release checkouts: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 199 unit/contract tests, and the build. Packaged Chrome on DSH `0.2.1-rc.5`, `0.2.0-rc.2` and `0.2.2-alpha.3` returned `"ok": true`.

### Release gates

- **Local aggregate acceptance:** passed 2026-11-03.
- **Paid provider:** passed 2026-11-03. `pnpm test:dsh:real` on the candidate ran on DSH `0.2.1-rc.5` with `deepseek-official/deepseek-flash`: 2 Role calls, both required Roles successful and non-empty, 86 and 48 durable events, project digest unchanged. The operator-authorized credential was read from a 0600 temporary file, deleted after the run, and never appeared in logs; the shared account balance dropped 0.16 CNY. The run covers the review chain, not `short-drama-breakdown` or `story-publish`.
- **New-user audit:** not rerun.

## 0.1.21 release evidence

0.1.21 moves the default host to DSH `0.2.1-rc.5` (the npm `latest` and `next`) and syncs Oh Story 0.9.2 and Drama Skills 0.10.0. NovelToGame 0.6.1 and video-recap 0.6.2 keep their pins.

### Local evidence

- Oh Story 0.9.2 (`f08a66ddd599`), 14 Skills, 7 Roles and `agents_version` 38; Drama Skills 0.10.0 (`d22979578d35`), 11 Skills with 6 passing selftests. Both were synced from clean checkouts of the release tags. The drama demo fixture files are unchanged; only their provenance commit moved.
- The new `story-publish` Skill is listed and routed by the DSH `story` entry, and its DSH bridge forbids operating a platform author backend. `story-cover` offers the prompt-only mode when no image capability is visible. Unit tests assert the 14-Skill catalog, the route and both bridge sentences.
- Between DSH `0.2.1-rc.4` and `0.2.1-rc.5`, 19 of the plugin's 20 DSH peer packages are byte-identical; `dsh-client-ui-chat` only adds `rawText` to the reasoning-body Slot, which the plugin does not use.
- On 2026-10-30, `pnpm verify:release` passed in a clean clone of the candidate (`84294ff`) with the upstream release checkouts: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 198 unit/contract tests, and the build. Packaged Chrome on DSH `0.2.1-rc.5`, `0.2.0-rc.2` and `0.2.2-alpha.2` returned `"ok": true`.

### Release gates

- **Local aggregate acceptance:** passed 2026-10-30.
- **Paid provider:** passed 2026-10-30. `pnpm test:dsh:real` ran on DSH `0.2.1-rc.5` with `deepseek-official/deepseek-flash`: 2 Role calls, both required Roles successful and non-empty, 94 and 68 durable events, project digest unchanged. The operator-authorized credential was read from a 0600 temporary file, deleted after the run, and never appeared in logs; the shared account balance dropped 0.15 CNY. The run covers the review chain, not `story-publish`.
- **New-user audit:** not rerun.

## 0.1.20 release evidence

0.1.20 widens the declared DSH range to the 0.2.2 prerelease line. The default host, development host and upstream Skill pins are unchanged from 0.1.19.

### Local evidence

- `engines.dsh` and the DSH peers add `>=0.2.2-alpha.2 <0.2.3-0`, and the Cordis and Schemastery peers add `^4.0.6-alpha.1` / `^3.18.6-alpha.1`. With the `semver` package, `0.2.0-rc.2`, `0.2.1-rc.2`, `0.2.1-rc.4`, `0.2.2-alpha.2` and `0.2.2-rc.1` satisfy the new range, and `0.2.3-alpha.1` does not.
- Compared with `0.2.1-rc.4`, 17 of the plugin's 20 DSH peer packages change their type declarations. A scratch copy with development dependencies and overrides on `0.2.2-alpha.2`, Cordis `4.0.6-alpha.1`, Schemastery `3.18.6-alpha.1` and the matching Cordis plugin alphas passed typecheck, 198 unit tests, 7 real-Cordis contract tests, the DSH boundary and the build.
- On 2026-10-29, `pnpm verify:release` passed in a clean clone of the candidate (`585f401`) with the three upstream release checkouts: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 198 unit/contract tests, and the build. Packaged Chrome on DSH `0.2.1-rc.4`, `0.2.0-rc.2` and `0.2.2-alpha.2` returned `"ok": true`.

### Release gates

- **Local aggregate acceptance:** passed 2026-10-29.
- **Paid provider:** not rerun. The Skills, bridge and default host are unchanged since the 0.1.19 run on `0.2.1-rc.4` below; the `0.2.2-alpha.2` line has deterministic packaged evidence only.
- **New-user audit:** not rerun.

## 上游 0.1.19 release evidence

0.1.19 moves the default host to DSH `0.2.1-rc.4` and syncs Oh Story 0.9.1, Drama Skills 0.9.2 and NovelToGame 0.6.1. video-recap 0.6.2 keeps its pin.

### Local evidence

- Oh Story 0.9.1 (`70d1cf426f8c`), 13 Skills, 7 Roles and `agents_version` 37; Drama Skills 0.9.2 (`fdb7b7c58017`), 11 Skills; NovelToGame 0.6.1 (`c3075f35cc14`), 7 Skills. All three were synced from clean clones of the release tags with the existing exclusion rules.
- Drama 0.9.1 no longer bundles the legacy JSON checkers, so only the six Skills that ship scripts carry a selftest. Drama parity now requires a passing selftest for every Skill with scripts, and all six pass. The drama demo fixture was re-copied from the pinned `examples/creator-first/EP001` and passes the bundled `creator_markdown_check.py`.
- Between DSH `0.2.1-rc.2` and `0.2.1-rc.4`, 18 of the plugin's 20 DSH peer packages are byte-identical. `dsh-api-session-controller` changes one doc comment. `dsh-client-ui-conversation` only adds a View-tab More menu, `ComposerSubmission.newSession` and a `whenDraftExists` draft option, none of which the plugin imports. The `@deepseek-ai/dsh` dependency set is unchanged.
- On 2026-10-27, `pnpm verify:release` passed in a clean clone of the candidate (`e723653`) with the three upstream release checkouts: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 198 unit/contract tests across 25 files, and the build. Packaged Chrome on DSH `0.2.1-rc.4` and `0.2.0-rc.2` returned `"ok": true`; a separate packaged Chrome run on `0.2.1-rc.2` also returned `"ok": true`.

### Release gates

- **Local aggregate acceptance:** passed 2026-10-27.
- **Paid provider:** passed 2026-10-27. `pnpm test:dsh:real` on the candidate source ran on DSH `0.2.1-rc.4` with `deepseek-official/deepseek-flash`. Both review Skills resolved to the installed plugin. There were 2 Role calls, and both required Roles returned successful, non-empty results. Story and drama produced 118 and 86 durable events, and the project digest remained unchanged. The operator-authorized credential was read from a 0600 temporary file, deleted after the run, and never appeared in logs. The account balance dropped 0.89 CNY during the run, an upper bound because other traffic shares the account.
- **New-user audit:** not rerun. 0.1.19 changes no workbench surface; the 0.1.17 audit below still describes the product flow.

## Four-direction slice audit (2026-10-25)

- Scope: branch `feat/next-4-directions`, unreleased on top of `80bfd19`. Commits: `a91069e` (scaffold: fleet/consistency contracts, route shells, client feature stubs, `.tmp/` ignore), `3fb12f8` (optional real-provider model evaluation harness), `1bfa6f7` (cross-workspace fleet), `61ae368` (structural consistency check), `21a2496` (audiobook N4-D services and tests), `3a37859` (audiobook N4-D panel), `73c8362` (fleet registry read through `Context.get`), `d73d2c1` (packaged-smoke probes for fleet, consistency and N4-D), `d03e141` (`test:eval:model` added to `verify`/`verify:portable`). No tag, release or publication was made.
- Fleet: `fleet.ts` resolves roots from the host `workspaceRegistry` or `OH_STORY_FLEET_ROOTS`, and `fleet-scanner.ts` reads only known metadata files through Node `fs/promises` with `realpath` containment and symlink rejection. Unit suites cover registry/env resolution, metadata aggregation, corrupt/unreadable metadata, realpath escape, 100-workspace limit, id/title path sanitisation, per-workspace timeout, unreadable roots and the 10-minute SWR cache with a 30-second refresh throttle (`fleet.test.ts` 20/20, `fleet-route.test.ts` 6/6, `fleet-view.test.tsx` 4/4). The first packaged smoke exposed a real-host defect the unit tests could not: Cordis only exposes injected services as properties, so the un-injected `workspaceRegistry` read as `undefined` and the route answered `supported:false` on every host. `73c8362` reads it through `Context.get("workspaceRegistry")` and keeps the property read only as a unit-test fallback; a new test supplies a fake `get()` context. The packaged probe now requires `supported:true`, at least one workspace, schema/generatedAt/totals/skipped shapes, no absolute workspace or home path, a throttled refresh answering `stale:true`, and the `书库总览` panel with totals, no error and no path leak. Independent review then fixed five scanner/assembly defects: chapter counts now cover root `正文/`, one-level `正文/<book-or-volume>/` and `<book>/正文/`; the shelf fallback counts only directories that actually contain chapters; the tracking probe is capped at 20 books and emits `tracking-unprobed` instead of a false `tracking-missing`; a throwing registry getter is classified as an unavailable service rather than a read failure; and the SWR cache key includes the timeout/concurrency limits while a throttled refresh returns the cached payload with `stale:true`. The panel now guards against out-of-order responses with a shared abort, and labels the `ok` badge as `可读`.
- Consistency: `consistency-index.ts` reads the current book's own `设定/` documents and `追踪/_tracking-state.json`; it deliberately does not use the `.oh-story/analysis` sidecar as the current book's bible because those sidecars describe other books and produced cross-book false positives in design review. `consistency-rules.ts` implements alias ambiguity (P2), location conflict (P2, with memory/dream/plan/leave-context suppression) and premature reveal (P1, with a minimum reveal window and evidence length). Relation conflict is intentionally omitted: opposite-relation detection over table/natural-language settings is unreliable and would create false positives. `GET` is zero-write; missing settings, corrupt tracking or unreadable chapters degrade to an empty report plus `skipped`; snooze requires `confirm:true` and writes only `.oh-story/consistency-snooze.json`. Suites: `consistency.test.ts` 29/29, `consistency-route.test.ts` 9/9, `consistency-view.test.tsx` 4/4. A local 20-chapter demo probe reported zero false positives. The packaged probe requires schema/ruleset 1, `readOnly:true`, a book title, at least one setting file, at least 20 chapters, numeric P1/P2 counts, a `skipped` array and no absolute paths; the browser probe opens the `一致性` panel, waits for the chapter bar and `问题汇总` group, and rejects errors or path leaks. Independent review fixed four more issues: the tracking fallback reads the workspace-root tracking file only for root `正文/` layouts, so a `书名/正文/` book no longer inherits another book's state; an empty root `正文/` no longer triggers a false multi-book 409, and root candidates must have direct/nested chapters or their own settings/tracking; premature-reveal findings are now retrospective and require full coverage of short facts or at least 60% of longer ones, removing eight-character scene-prefix false positives; snooze writes go through the sandbox/CAS path, a version conflict is a fixed 409, and filesystem errors no longer echo an absolute path. The panel reloads the currently selected chapter after a snooze instead of jumping back.
- Audiobook N4-D: batch creation accepts `chapters`/`all` (maximum 200), with a zero-write `dryRun` preview (per-chapter estimates plus stable skip reasons) and a `confirm:true` gate; recovery scans persisted jobs, demotes residual `running` to `paused`, and serially resumes only `autoResume` jobs; audit appends to `.oh-story/audiobook/audit.jsonl` without text or keys; GC previews by default and deletes only after confirmation, with containment checks and symlink rejection, limited to cache-without-meta, zero-byte audio, 24-hour export staging and (with `includeJobs`) terminal jobs older than 30 days; duration QC warns outside the 0.5–1.8 measured/expected ratio without changing job state; waveform decodes cached audio to 8 kHz mono PCM and buckets peaks under `.oh-story/audiobook/waveforms/`, with a 503 when ffmpeg is absent. The focused review rerun passed 14 files / 246 tests across the audiobook, fleet and consistency suites; the audiobook subset was `audiobook-gc` 12/12, `audiobook-jobs` 28/28, `audiobook-n4d` 19/19, `audiobook-route` 73/73, `audiobook-view` 18/18, `audiobook-waveform` 5/5, `audiobook-duration` 7/7 and `audiobook-export-full` 12/12. The packaged probe covers audit shape, GC preview with `mode:"preview"`, recovery rejection without confirmation (400) and a confirmed recovery report shape; it does not create a project or call TTS. Independent review fixed the operational hazards: GC confirmation now requires the `paths` echoed from the preview and deletes only requested paths that are still candidates after a rescan (changed/unrequested paths go to `skipped`), and cache directories without `meta.json` need a 10-minute minimum age; recovery re-checks job state, script existence/freshness, assignments and the character limit through the same execution gate as create/run, and the panel's automatic recovery is scoped to the current project and to `autoResume` jobs that are paused/running, with queued jobs left manual; audit summaries count events over all records but sum characters/cache hits/requests/cost from the latest record per job; a failed job now writes a failure audit event, and `actualRequests` increments before every HTTP attempt (including retries and cache-write failures); batch creation continues past a single bad chapter while reporting its stable reason; duration QC warnings are persisted and shown in the project view; and waveform `GET` is cache-only (404 on miss) while `POST` performs the ffmpeg decode, keeping the read route side-effect free.
- Model evaluation: `scripts/eval-model.mjs` is a dry-run-by-default, explicitly confirmed real-provider harness (Anthropic and OpenAI-compatible protocols), with request/input-token/output-token/cost budgets, retry with exponential backoff for 429/5xx/network errors, actual usage accounting, key redaction in provider errors and a separate `model-report.json` that never enters the deterministic report. `scripts/eval-model.test.mjs` is 26/26 against a local mock provider and is now part of `pnpm verify`; no real provider, network call or paid request was made in this pass. Independent review fixed the paid/budget paths: requests use `redirect:"manual"` so a 3xx cannot forward the API key; URL credentials and non-loopback plain HTTP are rejected; budgets are evaluated after every response including the last sample, and `max_tokens` is clamped by the remaining output/cost budget before each request; a missing `usage` stops further paid requests and yields `incomplete-usage` with exit 1; a 2xx response counts as a paid request before parsing, body-read timeouts are retryable, `--base-report` reports removed samples with a warning, and the default report goes to `.tmp/model-report.json` via an atomic temp+rename.
- Verification after review remediation: `pnpm verify` exited 0 — 94 test files / 1101 tests, ESLint, both `tsc` configs, `typecheck:lint`, five asset parity checks, DSH boundary, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation 7/7, eval-model 26/26, performance 6/6, and the build. The build printed `Browser bundle: 445843 bytes (600,000-byte budget)`. Packaged smokes ran sequentially on isolated `DSH_HOME` roots: `pnpm test:dsh` on DSH `0.2.1-rc.3` and `pnpm test:dsh:rc` on DSH `0.2.0-rc.2` both exited 0 with `"ok": true`, including all new route and browser probes. The first full-suite run after the fixes hit an unrelated 5-second timeout in `drama-adapters.test.ts` while the other 93 files passed; that file passed standalone and the immediately repeated full `pnpm verify` was green with the counts above.
- Not done / remaining risk: no real paid TTS, real ComfyUI generation or real model evaluation was run, so provider voice availability, latency, price, duration distribution and model quality remain unverified; the waveform bucketing is covered by synthetic PCM and route tests but not by a real ffmpeg decode; the two-week live-use gate (G2) was not executed; batch/auto-resume behavior under a real process kill was not exercised end-to-end (recovery is tested at the job-file level). The duplicate-run guard is in-process only: a second DSH process sharing the workspace is not fenced by a runner lease, so it could still start the same job; recovery runs synchronously inside one request, so a large `autoResume` batch can hold the request open; GC does not collect waveform or duration caches (both derived, but outside the current candidate set); audit append failures are best-effort and can be silent; and a workspace mixing root chapters with nested `正文/<book>/` chapters can still be ambiguous to the consistency book detector. npm publication, GitHub Releases and branch protection remain user-side actions.

## Independent review remediation (2026-10-25)

- Method: after the four-direction slice was implemented and first verified, four independent read-only agents reviewed disjoint scopes (audiobook, fleet, consistency, model evaluation) against the working tree on `feat/next-4-directions` (base `806dbbb`). They did not edit files. Every Critical finding was reproduced in code and tests before being fixed; the fixes and the focused reruns are summarized in the four-direction bullets above.
- Critical findings fixed: GC confirmation could rescan and delete job records the user never previewed (now confirms only echoed `paths` that remain candidates, with per-candidate revalidation); auto-resume bypassed source freshness, assignment and character limits (now shares `prepareChapterExecution` with create/run); consistency could read another book's root tracking file (fallback restricted to root `正文/` layouts); snooze could echo an absolute path and bypassed the CAS/sandbox write path (fixed 409/500 text and CAS writes); the eval harness followed redirects and forwarded the API key (now `redirect:"manual"`, 3xx is an error); the eval last sample could overshoot the budget (budgets evaluated after every response); the panel's automatic recovery was broader than the paid opt-in (now current project, `autoResume` paused/running only, `autoResumeOnly:true`).
- Important findings fixed: audit double-counted a job's create+complete records (latest per job for additive fields); `actualRequests` missed retries and cache-write failures (incremented on every attempt); failed jobs wrote no audit event; one bad batch chapter aborted the rest; duration QC warnings were persisted but invisible; waveform `GET` generated and cached (now cache-only, `POST` generates); fleet misclassified a throwing registry getter, miscounted root/nested chapters and books, probed unbounded tracking files, and could reuse a cache entry across limit changes; consistency reported false multi-book errors for empty root `正文/` and eight-character scene-prefix reveal noise; eval accepted 2xx without usable usage, ignored removed base-report samples, and wrote its default report to the tracked workspace; several smoke assertions were not awaited.
- Verification of the remediated state: see the verification bullet above (94 files / 1101 tests, bundle 445,843 bytes, both packaged smokes `"ok": true`). The review did not change the ownership boundary: no DSH Session, `workspace.json` or `~/.dsh` write was added. No tag, release, npm publication or merge to `main` was performed.

## 0.1.19 release evidence (2026-10-24)

- Scope: released the N3-2/N2 work as `@dsh-miaowu/dsh` 0.1.19. Commits: `c709dd4` (feature: pre-write snapshots, handoff verification, incremental backup cache, vault panel, server-sourced `availableActions`, drama float), `4855fd4` (release: versions, CHANGELOG, install docs), and `80bfd19` (fix: the vault panel starts fail-closed so the default-off guidance renders before the status request resolves).
- Local gate: `pnpm verify:release` exited 0 (85 test files / 974 tests; ESLint, both tsc configs, five asset parity checks, DSH boundary, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation 7/7, performance 6/6, build). The build printed `Browser bundle: 412086 bytes (600,000-byte budget)`; packaged smokes on isolated `DSH_HOME` were `"ok": true` on DSH `0.2.1-rc.3` and `0.2.0-rc.2`.
- CI correction: the first pushed tag pointed at `4855fd4`, whose GitHub CI packaged-smoke job failed — on Linux the vault panel briefly rendered its loading state because `disabled` started as `false`, so the default-off guidance was not yet in the DOM when the probe read it. `80bfd19` initializes it to `true` (fail closed); the local gate re-ran green, CI run [40111778171](https://github.com/zuiyi233/dsh-miaowu/actions/runs/40111778171) on `80bfd19` succeeded, and the annotated tag was re-pointed from `9eb4f12` to `202db1b` (commit `80bfd19`) with `--force-with-lease`.
- Remote state: `origin/main` = `e04c4e1`; `refs/tags/miaowu-v0.1.19` = annotated tag `202db1b` → commit `80bfd19`. The local release artifact is `release/dsh-miaowu-dsh-0.1.19.tgz` (22,422,473 bytes, SHA-256 `ea7b3b5a93aa60b41670f58e8fd1adb23cbf9f93ad1e1204f89ae89ae5d5c5e8`). Correction: the first pack was built before the vault fix and was never uploaded; the rebuilt tarball's `package/lib/client.js` hashes `48351e30…`, matching the tested `packages/dsh-plugin/lib/client.js`, while the stale pack's bundle was `30cea3c1…`. `release/` is gitignored and the file was not uploaded.
- Artifact consumption: installed the rebuilt tarball into an isolated `DSH_HOME` with `dsh plugin --profile compat add` (exit 0); `dsh --profile compat --dump-config` lists `@dsh-miaowu/dsh`, the installed package reports `0.1.19`, and its `lib/client.js` hashes `48351e30…` (matching the tarball and the tested build). The isolated home was removed afterwards.
- Prebuilt inventory: `release/dsh-miaowu-dsh-0.1.18.tgz` (22,444,498 bytes, SHA-256 `caf697882cae2d17defad3cdf7a51f9d45d02170be40f543fd6507803eae5f0c`) also installs as `@dsh-miaowu/dsh` 0.1.18 into an isolated profile and appears in `--dump-config`; it was built from fork commit `8054268`. A fork-native 0.1.17 prebuilt is not possible from the existing history: its release commit `8ff6019` still declares `@oh-story/dsh` and has no `packages/dsh-plugin/src/services/index.ts`, which the fork release preflight rejects. 0.1.16 remains the upstream-identity published baseline.
- Not published: the GitHub Release workflow is still `disabled_manually`, so the tag push produced no Release run and no 0.1.19 asset; the only Release remains `v0.1.16`. npm still returns 404 for `@dsh-miaowu/dsh`, and no `NPM_TOKEN`/`GITHUB_TOKEN` is present on this host, so npm publication and Release upload remain user-side actions. Branch protection for `main` could not be read without credentials (API 401).

## N3-1 client budget and lint typecheck (2026-10-24)

- Scope: raised the browser bundle guard from 400,000 to 600,000 bytes (`scripts/build-dsh-plugin.ts` now prints the actual size on success) and cleared the 41 pre-existing `tsc -p tsconfig.lint.json --noEmit` errors in `scripts/native-dsh-smoke.ts`. The new `pnpm typecheck:lint` is part of both `verify` and `verify:portable`. No runtime behavior changed: the edits narrow `null` checks that had compared against `undefined`, assert textarea/iframe element types inside browser callbacks, and type the six compact-layout boxes as a tuple after the existing null guard.
- Verification: `pnpm verify` exited 0 (84 test files / 956 tests; ESLint, TypeScript, `typecheck:lint`, five asset parity checks, DSH boundary, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation 7/7, performance 6/6, build). The build printed `Browser bundle: 399864 bytes (600,000-byte budget)`. `pnpm test:dsh` exited 0 on an isolated `DSH_HOME` with `"ok": true` on DSH `0.2.1-rc.3`; `pnpm test:dsh:rc` also exited 0 with `"ok": true` on DSH `0.2.0-rc.2`.
- Not done: no commit, tag, release or publish. Chunk splitting was evaluated — the host exposes package-local `client.<name>.js` chunks through `require.async` and official plugins already use them — but it was deliberately not implemented; 600,000 is a ceiling, not a target.

## N3-2 / N2 reliability close-out (2026-10-24)

- Scope: finished the remaining P2 UI/interface debt and the three P1-B reliability gaps. N3-2: `GET /oh-story/vault/secrets` without `name` now returns only sorted names (no master-key read, no ciphertext), and the workbench gained a default-off vault panel; run/step/candidate `availableActions` now ship from the server state machine and the client transfer tables were deleted; the drama production view can be dragged into its own float window with the existing per-session/workspace layout persistence; `read-hash-1m` uses the median of five samples against the unchanged 500 ms budget; the 41 pre-existing `tsc -p tsconfig.lint.json` errors in `scripts/native-dsh-smoke.ts` are cleared and the smoke now probes vault default-off, the drama float window, `availableActions` and handoff verification.
- N2: added `onWorkspaceBeforeWrite` to the host extension registry, wired into `history.ts:rollbackToVersion` and `tasks.ts:commitFileCandidate` before their whole-file overwrites. The guard snapshots once per `realm.fs` per 10 minutes, shares one in-flight snapshot across concurrent writes, silently skips non-creative workspaces and ambiguous multi-book workspaces, and blocks the write with HTTP 500 when the snapshot fails. Automatic snapshots collect the creative tree only (kind `snapshot`, not `full`): re-collecting `.oh-story` would let the ever-growing history JSONL cross the per-file limit and turn every rollback into a permanent 413. Manual dashboard snapshots still cover `.oh-story`. Added `POST /oh-story/continuity/handoff/verify` and a “校验交接清单” panel action that re-hash every file listed in an imported manifest and recompute the sorted checksum with zero writes. Backup summaries now cache per file `{version,size}` and only re-parse new or changed bundles.
- Verification: `pnpm verify` exited 0 (85 test files / 974 tests; ESLint, both tsc configs, five asset parity checks, DSH boundary, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation 7/7, performance 6/6, build), and the build printed `Browser bundle: 412086 bytes (600,000-byte budget)`. Packaged smokes ran sequentially on isolated `DSH_HOME` roots: `pnpm test:dsh` exited 0 with `"ok": true` on DSH `0.2.1-rc.3`, and `pnpm test:dsh:rc` exited 0 with `"ok": true` on DSH `0.2.0-rc.2`; both runs include the N3-2 vault, drama-float, `availableActions` and handoff-verify probes. Focused suites cover the pre-write hook being observed before the write, a throwing hook blocking rollback/candidate apply with the file unchanged, one snapshot under three concurrent calls, 10-minute reuse, ambiguity/empty-workspace skips, failure not consuming the throttle window, handoff verify (match/changed/missing/unsafe/bad checksum/bad structure), and incremental backup parsing (exactly one extra read after adding a backup).
- Release readiness: `node scripts/release.mjs check --tag miaowu-v0.1.18` exited 0 against `HEAD` (tag absent, so it validated the source commit and metadata only). GitHub could not be reached from this host (`git ls-remote origin main` ended in `Recv failure: Connection was reset`) and the `gh` CLI is not installed, so no tag push, Release, npm publish or branch-protection change was attempted. All of those remain user-authorized remote actions.
- Not done: the G2 “two weeks of daily use across 100 projects” gate was **not** executed; no synthetic scan is presented as a substitute. Nothing was committed, tagged, released or published in this pass.

## Upstream skill sync: Drama 0.9.2 / NovelToGame 0.6.1 (2026-10-24)

- Scope: synced the two Skill sets whose latest GitHub release was ahead of the pinned manifest commit. Drama moved from `dafe80ee390e` (0.9.0) to `fdb7b7c58017` (v0.9.2 release commit); NovelToGame moved from `7758caa8d957` (0.6.0) to `c3075f35cc14` (v0.6.1 release commit). Oh Story stays at `74080143dd1a` (its latest release, v0.9.0; upstream main has one later unreleased commit) and video-recap-skills stays at `5785c33d8b51` (already past the v0.6.2 release; upstream main has two later unreleased commits). Unreleased main commits were not pulled in.
- Changed: `packages/knowledge/drama` now carries 192 bundled files (39 modified, 34 removed, 0 added vs the previous pin) and `packages/knowledge/novel-to-game` 141 files (22 modified). Upstream moved the old JSON checkers out of five Drama Skills, so the bundled selftests drop from 11 to 6; `scripts/check-drama-parity.ts` now requires one selftest per Skill that still ships Python tooling instead of one per Skill. The Drama demo fixture files and `scripts/demo-fixtures/sources.json` (commit plus four hashes/byte counts) follow v0.9.2; the README/README_EN/plugin README/ARCHITECTURE pins and the provider contract comment were updated, and CHANGELOG records the sync.
- Line endings: both upstream checkouts were cloned with `core.autocrlf=false` because this Windows host has `core.autocrlf=true` while `.gitattributes` declares `* text=auto eol=lf`. Without it the synchronizer hashes CRLF working-tree bytes that Git would normalize to LF on commit. After re-sync, `git diff` emitted no CRLF-normalization warnings, an unchanged sample file produced no diff, and all 333 manifest entries matched their working-tree hashes.
- Verification: `pnpm assets:check` with `DRAMA_SKILLS_UPSTREAM_DIR` / `NOVEL_TO_GAME_UPSTREAM_DIR` pointed at the two release-tag checkouts passed all five parity checks and compared the fixture bytes and upstream HEADs. `pnpm verify` exited 0: ESLint, TypeScript, the five asset parity checks, the DSH boundary, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation 7/7, performance 6/6, 84 test files / 956 tests, and the build. Packaged smoke `pnpm test:dsh` exited 0 on DSH `0.2.1-rc.3` with `"ok": true`, 13 Oh Story / 11 Drama / 7 NovelToGame Skills, 3 user-invocable video entries, `roleToolE2e: true` and `comfyuiToolE2e: true`.
- Not done: no commit, tag, release or publish; the paid-provider run (`pnpm test:dsh:real`) was not run. The two unreleased upstream main commits for Oh Story and video-recap remain unsynced by design; they need a separate reviewed sync if wanted.

## DSH host cohort bump to 0.2.1-rc.3 (2026-10-24)

- Scope: moves the declared and tested development cohort from DSH `0.2.1-rc.2` to `0.2.1-rc.3`, which is npm `next` (npm `latest` still points at `0.2.1-rc.2`, so install guidance no longer calls the default `latest`). Changed: `pnpm-workspace.yaml` (116 `overrides` / `minimumReleaseAgeExclude` entries), `packages/dsh-plugin/package.json` (20 `devDependencies`), the default `dshVersion` in `scripts/native-dsh-smoke.ts` and `scripts/native-dsh-real.ts`, and current-guidance text in `README.md` / `README_EN.md` / `packages/dsh-plugin/README.md` / `docs/RELEASING.md` / `docs/ARCHITECTURE.md` / `docs/PERFORMANCE.md` / `AGENTS.md`. `pnpm-lock.yaml` regenerated: `+69 -68` packages, zero residual `0.2.1-rc.2`.
- No interface change was needed and none was made. The peer ranges already admitted `0.2.1-rc.3` (`>=0.2.1-alpha.1 <0.2.2-0`), so `peerDependencies` are untouched; Cordis stays `4.0.5` because the rc.3 satellites still declare `@deepseek-ai/cordis ~4.0.5`.
- Artifact-level compatibility evidence: both published tarballs were extracted and the trees byte-compared for all 13 `@deepseek-ai/dsh-*` packages the plugin source imports, plus `@deepseek-ai/dsh-api-session-controller`, which is a declared peer rather than a direct import (14 packages total). 13 differ only in `package.json` version strings. `@deepseek-ai/dsh-api-session-controller` differs in one extra file, `lib/types/client/sessions/service.d.ts`, and that diff is a single JSDoc sentence with no type or signature change. `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` are not on the DSH host version line (they keep their own `4.0.5` / `3.18.5` coordinates) and were not byte-compared; for Cordis the requirement itself was checked and is unchanged. The `0.2.0-rc.2` corridor test is unchanged and still passes against a plugin compiled against the rc.3 cohort.
- Verification on the rc.3 cohort: `pnpm verify` exited 0 (84 test files / 956 tests passed, 0 skipped — identical counts to the `0.2.1-rc.2` baseline), client bundle 399,864 bytes inside the 400,000 budget, and the packaged smokes ran sequentially on isolated `DSH_HOME` roots — `pnpm test:dsh` `"ok": true` with `"dshVersion": "0.2.1-rc.3"`, `pnpm test:dsh:rc` `"ok": true` with `"dshVersion": "0.2.0-rc.2"`, both exit 0.
- Correction recorded so the claim is not repeated: pnpm 11's `minimumReleaseAge` does not block a same-day host release. Measured against pinned pnpm 11.7.0, installing 10-hour-old `0.2.1-rc.3` exits 0 and pnpm writes the exclusions itself; an exemption added to the smoke harness for that reason was confirmed to be a no-op and reverted. The first attempt at the package byte-comparison reported "0 differences" while every extraction had actually failed — the re-run carries a non-zero file-count control per package.
- Stage boundary (superseded below — see “Production profile upgrade”): at the point this cohort audit was written, only the source and verification lanes had moved. The real profile was then untouched, still on the `0.2.1-alpha.5` cohort with the `0.1.16` tarball, and nothing under `~/.dsh` had been written. Making rc.3 the *released* default, and any plugin version bump, remain separate publication decisions. GitHub was unreachable during the audit (`git fetch upstream` failed to connect), so upstream `oh-story-dsh` freshness is established only against the cached ref `41ed015` (v0.1.18), which this branch already contains; the registry-side detector reports the sole outstanding deltas as DSH host `0.2.1-alpha.5` (`alpha`) and `0.2.1-rc.3` (`next`), not upstream plugin code.

## Production profile upgrade to 0.2.1-rc.3 (2026-10-24)

- This supersedes the “production untouched” boundary above. Two facts about this machine corrected an assumption carried in from the handbook: the profile does **not** keep its own host cohort — every one of the 223 `@deepseek-ai/*` entries under `~/.dsh/profiles/node_modules` is a symlink into the global npm install (`…/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/*`), npm does **not** hoist those 302 satellites to the top level, and the profile's own `pnpm-lock.yaml` never mentions `@deepseek-ai/dsh` at all. So bumping the global CLI is what moves the production runtime; the handbook's two-cohort split does not apply to this layout.
- Backups taken first, in place, without overwriting the older `.bak-adapt0.2` pair: `package.json`, `pnpm-lock.yaml` and `cordis.patch.yml` each gained a `.bak-rc3-20261024` sibling. Rollback for the host is `npm install -g @deepseek-ai/dsh@0.2.1-alpha.5`.
- Host: `npm install -g @deepseek-ai/dsh@0.2.1-rc.3` pinned (never a tag) — exit 0, `dsh --version` reports `0.2.1-rc.3`, and `dsh-fs` / `dsh-tools` / `dsh-agent` / `dsh-base` under the nested tree all report `0.2.1-rc.3`, confirming the symlinked profile cohort followed. npm's `allow-scripts` gate initially blocked five install scripts; a second run allowed only the three our own smoke harness also allow-builds (`@deepseek-ai/dsh-subprocess-local`, `koffi`, `node-pty`), leaving `@google/genai` and `protobufjs` blocked as in the harness.
- Plugin: packed from `main` via `pnpm pack:release` → `release/dsh-miaowu-dsh-0.1.18.tgz` (22,444,498 bytes), copied to `~/.dsh/tarballs/`, installed with the documented `dsh plugin --profile web add` (exit 0) rather than by hand-editing the profile. The profile dependency now resolves to `0.1.18`, the `dsh.profile.bundles` list is unchanged, and `cordis.patch.yml` is **byte-identical to its backup** — the user's provider/model configuration was not rewritten.
- Boot evidence: `dsh web --no-open` started on `127.0.0.1:3080` and printed exactly one activation problem, naming `dsh-better-sidebar`. Our own route answered — `GET /oh-story/audiobook` and `/oh-story/diagnostics` returned `404 {"error":"DSH 会话不可用。"}`, and that string is thrown by `packages/dsh-plugin/src/workspace-route.ts:495`, so the fork's request handler was running. The server was then killed by its listening PID via `netstat` + `taskkill /F /T` (the wrapper-PID trap in `AGENTS.md` §3.6). `~/.dsh/sessions` went 3 → 3, so the probe created nothing; the three pre-existing session directories are empty, which is why no valid `sessionId` was available for a 200 response — the deep functional assertions for that live in the isolated packaged smoke above, not in this production probe.
- Pre-existing defect, **not** caused by this upgrade: `dsh-better-sidebar` 0.18.1-alpha.1 declares `inject: ["webServer", "sessions", "webRuntime", "tools"]`, and a grep over the installed host tree finds `webRuntime` in **0** files under `0.2.1-rc.3` **and 0** under a fresh `0.2.1-alpha.5` install. As a control that the method is not blind, `trustedHosts` (consumed from that same `ctx.webRuntime`) appears in 16 files in each cohort. The sidebar therefore could not activate before the bump either; its peers (`^0.2.1-alpha.1`) do accept rc.3, so this is a missing host service, not a peer-resolution failure. Likewise the 14 dangling profile symlinks (e.g. `node-addon-landlock-run`) were recorded as broken **before** the upgrade.
- Remaining production risk: `koffi@3.1.1` ships no prebuilt binary and its install script is a silent no-op here (`cnoke --prebuild` exits 0 without producing `build/`; MSVC `cl.exe` is absent, only cmake and msys2 gcc exist), so the FFI-backed paths are unbuilt. Both npm registries serve an identical tarball (same `dist.integrity`), so this is not mirror corruption. It is boot-safe: `dsh-fs-local` loads koffi lazily inside `async function win32()` (`await import("koffi")`) for `advapi32`/`kernel32` ACL calls, so ordinary startup does not touch it — but Windows ACL sandboxing, the native directory picker, `dsh-win32-process` and the JSONL session-persistence worker could each fail when exercised. Not verified in this pass.

## Audiobook N4-A audit (2026-10-21, final review 2026-10-22)

- Scope: working tree on `feat/post-sync-p0p2`, full-slice audit base `3f01f6a` (implementation start; the audiobook service commits predate this audit). `7496df3` is only the later creative-directory ordering fix, not the slice base. The slice adds: project/script/job/cache services, the OpenAI-compatible TTS client, ffmpeg export and preflight, `/oh-story/audiobook/*` routes, the story-workbench 有声剧 panel, `有声剧/` in the creative directories and backup roots, plus packaged smoke probes. All state is workspace files under `有声剧/` and `.oh-story/audiobook/`; no DSH Session, `workspace.json` or `~/.dsh` write is added.
- `pnpm verify` exited 0: ESLint, TypeScript, the five asset parity checks, the DSH boundary audit, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation harness 7/7, performance harness 6/6, 72 test files / 834 tests passed with 1 skipped (835 total), and the build. The client bundle is 386,196 bytes against the 400,000-byte budget.
- Audiobook suites: `audiobook-project.test.ts` 9/9, `audiobook-script.test.ts` 12/12, `audiobook-cache.test.ts` 16/16, `audiobook-tts.test.ts` 18/18, `audiobook-jobs.test.ts` 24/24, `audiobook-export.test.ts` 21 tests with 1 skipped, `audiobook-route.test.ts` 41/41 and `audiobook-view.test.tsx` 7/7 (147 passed, 1 skipped). They assert path containment, CAS project/script/job writes, deterministic segment ids and source offsets, content-addressed cache hits with zero TTS requests, zero-byte cache misses, cost estimates, TTS retry/timeout/oversize/malformed-response handling, per-segment failure isolation, confirmation gates on job start/resume/export, source-hash freshness before create/resume/export, queued/running/failed resume with an in-flight 409, segment-audio containment, stderr path redaction that keeps the diagnostic, and the panel's dry-run cost confirm and read-only preflight/error rendering.
- Packaged smoke probes added in `scripts/native-dsh-smoke.ts`: the Host environment now carries a TTS sentinel (or the developer's exported `OH_STORY_TTS_API_KEY`), and `GET /oh-story/audiobook?sessionId=...` must answer 200 with `preflight.ttsKey` exactly `present` (the injected key has to reach the Host), boolean `ffmpeg`/`ffprobe`, array `sources`/`projects`/`errors`, a non-empty `sources` list in which at least one source reports chapters (so discovery cannot silently return `[]`), and a payload whose parsed strings and raw serialization contain neither the key value nor the workspace root or home directory; a failure prints counts and source shapes, never the payload. In the browser workbench the `有声剧` button opens a drawer whose heading and preflight chips show the TTS key status (never the key value) plus ffmpeg/ffprobe state, with no `.oh-diag-error`, no browser error and no absolute path or key leak in text or markup. The probe never creates a project and never calls TTS.
- Packaged smoke results (final build, run sequentially on isolated `DSH_HOME` temporary roots): `pnpm test:dsh` on DSH `0.2.1-rc.2` exited 0 with `"ok": true` and `"provider":"local-fixture"`; `pnpm test:dsh:rc` on DSH `0.2.0-rc.2` exited 0 with `"ok": true`. Both runs exercised the new HTTP probe and the 有声剧 panel probe before the existing story-workbench assertions.
- Limitations: `ffmpeg` and `ffprobe` are absent on this audit machine, so the preflight reports them as not ready and no real MP3 encode, concat or duration probe was performed; the 1 skipped export test is the real-ffmpeg case. No real paid TTS request was made (the TTS suite uses a local fake OpenAI-compatible server), so provider-specific audio bytes, latency and price remain unverified. N4-A supports one chapter with one narrator only; BGM/effects, cue timeline, M4B, subtitles, loudness normalization, multi-role casting and automatic resume after a DSH restart are not implemented (N4-B/C/D), and P3 remains gated.

## Audiobook N4-B audit (2026-10-22)

- Scope: working tree on `feat/post-sync-p0p2` after the N4-A audit. N4-B adds a validated `cast` (exactly one narrator, unique ids, reserved `unknown` rejected), CAS-guarded per-segment speaker assignment, assignment preservation across re-parse, per-segment voice resolution in cost planning/jobs/export, and an unassigned-dialogue gate. All state stays under `有声剧/` and `.oh-story/audiobook/`; no DSH Session, `workspace.json` or `~/.dsh` write is added.
- `pnpm verify` exited 0: ESLint, TypeScript, the five asset parity checks, the DSH boundary audit, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation harness 7/7, performance harness 6/6, 73 test files / 855 tests passed with 1 skipped (856 total), and the build. The client bundle is 394,416 bytes against the 400,000-byte budget.
- Audiobook suites: `audiobook-cast.test.ts` 4/4, `audiobook-project.test.ts` 11/11, `audiobook-script.test.ts` 14/14, `audiobook-cache.test.ts` 16/16, `audiobook-jobs.test.ts` 28/28, `audiobook-export.test.ts` 24 tests with 1 skipped, `audiobook-route.test.ts` 44/44, `audiobook-view.test.tsx` 10/10 and `audiobook-tts.test.ts` 18/18 (168 passed, 1 skipped). They assert: cast validation and 4-member save/restore; assignment CAS, unknown segment/speaker rejection, narration-only-narrator rule, id recomputation and clearing to `unknown`; re-parse preserving assignments by `(kind, text, sourceStart)` with `preserved`/`dropped` counts; per-segment voice cache keys and exactly one re-request after changing a single assignment or one character voice; `GET /oh-story/audiobook/script` zero writes; project-view `unassignedSegments`; and 409 gates on dry-run, job create, resume and export, including a queued job turning `failed` when execution finds unassigned dialogue. A 10-chapter sample with narrator + three characters issued 40 requests on the first pass, covered all four voices, and issued zero on a full replay.
- Packaged smoke: `pnpm test:dsh` on DSH `0.2.1-rc.2` and `pnpm test:dsh:rc` on `0.2.0-rc.2` both exited 0 with `"ok": true`. The existing audiobook overview/panel probes still pass; no project is created and no TTS call is made.
- Limitations: `ffmpeg`/`ffprobe` remain absent on this machine, so no real MP3 encode/concat/duration probe was performed (the real-ffmpeg export test is skipped). No real paid TTS request was made; provider-specific voice availability, latency and price remain unverified. N4-B does not add BGM/effects, cue timeline, M4B, subtitles, loudness normalization, whole-book batching or automatic resume after a DSH restart (N4-C/D), and P3 remains gated.

## Audiobook N4-C audit (2026-10-24)

- Scope: `feat/audiobook-n4c` at `4901e87`, extending the N4-B slice into the complete audiobook pipeline: asset authorization, an editable cue timeline, ffprobe-measured durations, real ffmpeg mixing with two-pass loudness normalization, SRT/LRC subtitles, chaptered M4B with a cover, and a release package with a recomputable manifest. New services under `packages/dsh-plugin/src/services/`: `audiobook-assets.ts` scans `素材/音乐` and `素材/音效`, persists the `素材/授权.json` authorization document through CAS and refuses cues over unauthorized assets (`assertCuesAuthorized`); `audiobook-timeline.ts` provides `DEFAULT_PAUSE_MS = 120`, `buildTimeline`, `cueWindow` and `assertCueWindow`; `audiobook-duration.ts` caches ffprobe-measured durations content-addressed under `.oh-story/audiobook/durations/`; `audiobook-mix.ts` builds the concat/apad/amix filter graph plus the two-pass loudnorm arguments and parses the measurement; `audiobook-subtitles.ts` renders SRT/LRC with greedy line packing at 42 characters; `audiobook-m4b.ts` writes ffmetadata chapter blocks and the M4B/cover arguments; `audiobook-package.ts` writes `发布/发布清单.json` with per-file sha256 and a recomputable checksum; `audiobook-asset-provider.ts` adds `LocalAssetProvider` and `ComfyUiMusicProvider`, which reuses the existing `oh_story_comfyui` tool and writes the generation receipt back into the authorization document. `audiobook-binary.ts` gained `hash` and `copy`. Routes add `GET`/`PUT /oh-story/audiobook/assets` and `POST /oh-story/audiobook/assets/generate` (generation requires `confirm: true`, `preview` writes nothing, an unconfigured ComfyUI is a 503, a returned file outside the book's `素材/` directory is a 403 with no authorization written, and a failed authorization save rolls back the files generated by that request); `POST /oh-story/audiobook/export` keeps the N4-B single-chapter MP3 body and adds `formats` (`mp3`/`m4b`/`subtitles`/`package`) plus `preview` (preflight, zero writes), and the full export runs staging → promote → package → manifest last. The 有声剧 workbench panel adds `AssetPanel` and `ExportPanel`: an unauthorized asset cannot be added as a cue, a full export stays disabled while the preflight is not ready, and generation/export go through `window.confirm` without rendering a key or an absolute path. State stays under `有声剧/<book>/` (`素材/`, `封面/`, `字幕/`, `发布/`) and `.oh-story/audiobook/` (duration cache, jobs, export staging); no DSH Session, `workspace.json` or `~/.dsh` write is added.
- `pnpm verify` exited 0: ESLint, TypeScript, the five asset parity checks, the DSH boundary audit, the release / upstream-update / sync-factory / evaluation / performance harnesses, 84 test files / 956 tests passed, and the build. The client bundle is 399,864 bytes against the 400,000-byte budget.
- Real-ffmpeg acceptance (`tests/audiobook-ffmpeg.test.ts`, run against real ffmpeg/ffprobe 9.0.2 on this machine, not faked): the two-pass loudnorm master measures integrated −16.0 LUFS, inside the −16 ± 1 gate, with a true peak of −10.6 dBFS, below the −1.5 dBTP target; the mix master's measured duration is 920 ms, equal to the timeline length; the synthesized M4B carries 2 chapters and an `attached_pic` cover stream. The loudness readings are parsed from the ffmpeg 9 ebur128 `Summary:` block (`Integrated loudness: I: … LUFS`, `True peak: Peak: … dBFS`); the plan's original `/I:\s+…/` and `/True peak:/` patterns are wrong on ffmpeg 9 — the first matches a per-frame statistics line, the second never reaches the number under its `Peak:` sub-label — so the test anchors on the summary headings without relaxing the gates. Stated honestly: `TP=-1.5` is baked into the loudnorm apply arguments, so the true-peak ceiling has limited discriminating power; this run is evidence for the mix / chapter-table / cover-embedding chain, not an independent peak-limiter proof.
- Packaged smoke, run sequentially on isolated `DSH_HOME` temporary roots: `pnpm test:dsh` on DSH `0.2.1-rc.2` and `pnpm test:dsh:rc` on `0.2.0-rc.2` both exited 0 with `"ok": true`. The audiobook overview/panel probes still create no project and make no TTS or ComfyUI call.
- Limitations: N4-C does not do whole-book batching at the ≥20-chapter scale or automatic resume after a process interruption, cost/actual-request auditing with orphan-file governance, the 0.5–1.8 TTS-duration ratio re-check in duration QC, waveform preview, a real paid provider, or the two-week live-use sample — all of these remain N4-D. Documented deviations from the design document: cue and asset paths are workspace-relative rather than the book-relative examples of spec §4.3, matching every other audiobook path in this plugin; the manifest's `providerReceipts` carries asset-generation receipts plus the `cost` block, and the per-endpoint/per-voice TTS receipts of spec §4.4 are not part of this slice; external asset generation needs a configured ComfyUI workflow and the route answers 503 when it is absent. Neither a real paid TTS request nor a real ComfyUI generation was made — the asset-provider suites inject a fake `oh_story_comfyui` port — so provider audio, latency and price remain unverified. P3 remains gated.

## P1-A self-diagnostics / P1-C sync factory audit (2026-10-20)

- Scope: working tree on `feat/post-sync-p0p2` over base `57d9206` (uncommitted at audit time). This adds the `.oh-story` schema/inventory/migration foundation, the six-group read-only diagnostics engine and panel, redacted support bundles, explicit repairs, the startup precheck, the `pnpm sync:upstream` skeleton, and build-time minification of inline CSS.
- `pnpm verify` exited 0: ESLint, TypeScript, the five asset parity checks, the DSH boundary audit, release 25/25, upstream-update 3/3, sync-factory 16/16, 61 test files / 650 tests, and the build. The client bundle is 392,311 bytes against the 400,000-byte budget; the headroom comes from minifying every `?inline` stylesheet at build time, not from raising the budget.
- Diagnostics-specific suites: `state-inventory.test.ts` 15/15, `state-migrations.test.ts` 16/16, `diagnostics.test.ts` 41/41, `diagnostics-route.test.ts` 14/14, `diagnostics-view.test.tsx` 3/3. Writer tests assert `schemaVersion: 1` for shelf, foreshadows/snooze, analysis sidecars and annotations.
- Packaged smoke `pnpm test:dsh` on DSH `0.2.1-rc.2` and `pnpm test:dsh:rc` on `0.2.0-rc.2` both exited 0 with `"ok": true` (the first rc attempt aborted while installing the host because the npm registry reset the `undici` download; the retry passed). The smoke now also probes `/oh-story/diagnostics` (six groups, `readOnly: true`, P0 count 0, no absolute workspace/home paths), `/oh-story/state/inventory` (schemaVersion 1, 15 unique descriptors on canonical `.oh-story` paths, enum-valid statuses and no corrupt/newer document in a fresh workspace), the support-bundle confirmation gate (400 without `confirm: true`), bundle redaction, and the browser panel (six group headings, refresh, no P0, no leaked paths).
- Independent review found and the implementation fixed: a false corrupt search index caused by enumerating `index/meta.json`; migration repair buttons that had no plan for JSONL/top-level-array docs; a GET-plan → POST-apply timestamp mismatch; uncompensated partial writes during migration; session-read failures misclassified as malformed messages; per-entry warnings for presence-only vault files; case-sensitive Windows path redaction; and a vacuous Windows path assertion in the smoke. Rollback now rejects derived/secret/immutable descriptors and a manifest id mismatch; migrations skip immutable backups.
- Known limits: the installed DSH fs seam has no delete API, so expired-lock cleanup reports files and asks the user to remove them rather than deleting; `sessionQuery.readSession` has no abort signal, so the five-second bound classifies a timeout but cannot cancel the underlying read; history/audit JSONL, top-level task arrays and derived/immutable data are readable but intentionally excluded from v1 migration; no paid real-provider run (`pnpm test:dsh:real`) was made.

## P1-B continuity / P2-A evaluation / P2-B benchmark audit (2026-10-21)

- Scope: working tree on `feat/post-sync-p0p2` over `c6b63b1` (uncommitted at audit time). It adds the continuity cockpit, the structural evaluation and raw-primitive benchmark skeletons, UTF-8 client output, and packaged smoke probes for the new route and panel.
- `pnpm verify` exited 0: ESLint, TypeScript, the five asset parity checks, the DSH boundary audit, release 25/25, upstream-update 3/3, sync-factory 16/16, evaluation harness 7/7, performance harness 6/6, 64 test files / 686 tests, and the build. The client bundle is 372,317 bytes against the 400,000-byte budget; the size comes from full minification, build-time CSS minification and direct UTF-8 output (esbuild's default ASCII charset escaped every Chinese string).
- Continuity suites: `continuity.test.ts` 27/27, `continuity-route.test.ts` 6/6, `continuity-view.test.tsx` 3/3. They assert that overview and handoff perform zero writes; that snapshot requires boolean `confirm: true` and writes one full backup containing `.oh-story` state but not `vault/master.key`; that a `书名/正文/` project snapshot includes `书名/正文/…` and `书名/大纲/…` creative files, not just state; that snapshot refuses 413 on an oversize file or the 2,000-file cap and 409 on multi-book ambiguity without writing; that handoff hashes a 64-hex checksum, records unreadable/oversize creative and state files under `skipped`, refuses at the 2,000-file cap instead of truncating, and refuses ambiguous multi-book workspaces; that both book layouts and `.active-book` are discovered, while an empty `书名/正文/` is not counted and a broken `.active-book` raises `active-book-invalid` P1; that cross-layout and direct-chapter-plus-nested-book ambiguities produce P1; that absolute/`..` paths inside editable state never reach risk paths or recent saves; and that chapter-scoped snoozes do not hide due foreshadows outside their scope.
- Packaged smoke `pnpm test:dsh` on DSH `0.2.1-rc.2` and `pnpm test:dsh:rc` on `0.2.0-rc.2` both exited 0 with `"ok": true`, rerun on the final build after the review fixes. The new probes cover GET `/oh-story/continuity` (novel, at least 20 chapters, next chapter at least 21, no P0, no absolute paths), GET `/oh-story/continuity/handoff` (64-hex checksum, a `正文/` file, `skipped` and `excluded` arrays), POST snapshot without confirmation (400 with no write), and the `驾驶舱` panel (今天/风险 headings, P0 0, three actions, no absolute path leak).
- Independent review initially returned FAIL with two P1 findings: the cockpit snapshot called `createBackup(..., "snapshot")`, which collects only the creative tree despite promising `.oh-story` state, and chapter discovery missed the supported `正文/<书名>/第N章.md` layout. Fixes: snapshot now creates a full backup (state included, `vault/master.key` still excluded); `.active-book`, nested-book and multi-book detection were added; handoff truncation is an explicit 413 and depth/size/non-UTF-8 skips are recorded; invalid tracking is a P1; the panel shows the active book root and tracking, guards against stale refreshes, and reports skipped handoff files; duplicate-heading evaluation is per file; the perf harness gained an over-budget unit test and a non-empty-root refusal test. A scoped re-review then returned FAIL (narrow): the first-level `书名/正文/` multi-book layout still silently selected the first child. The fix enumerates first-level book roots and keeps the workspace root when more than one exists, so both layouts now raise the same `active-book-missing` P1; `.active-book` was also added to handoff and the full snapshot, and the task-exclusion wording now matches what the code actually skips. New tests cover first-level multi-book ambiguity, `.active-book` in a full snapshot and history depth-limit skips. A final independent review then returned FAIL with three P1 and one P2 findings, all confirmed against the code and fixed: (1) the full snapshot ignored the detected root, so a `书名/正文/` project was backed up as state only; the backup collector now takes the root as an extra scope, with a test proving nested book files are present; (2) the backup collector truncated at 2,000 files and skipped oversize files silently; `createBackup` gained a `requireComplete` mode that refuses with 413 before writing, tested for both cap and oversize; (3) detection still chose `正文/甲` when `乙/正文` also existed, treated direct chapters plus a nested book as unambiguous, counted an empty `书名/正文/`, and hid an invalid `.active-book` as absent; candidates from both layouts are now unified, only chapter-bearing first-level roots count, and invalid pointers raise `active-book-invalid` P1; (4) risk/recent-save paths copied from user-editable JSON could surface absolute or `..` paths; they are now filtered. `continuity.test.ts` ended at 27/27 and the full suite at 686/686.
- P2-A is a deterministic structural harness only: fixed corpus, rubrics, two-version comparison, badcase schema and JSON/Markdown reports. `eval-quality.test.mjs` is 7/7. No provider call, model call or network call was made, and the tool is not a release gate. See `docs/EVALUATION.md`.
- P2-B measures raw filesystem/JSON primitives on a synthetic 1,000-chapter / 1M-CJK-character / 10k-file workspace. `perf-scale.test.mjs` is 6/6; the full benchmark is not in the gate. The recorded local runs include a final `read-hash-1m` of 537.32 ms against a 500 ms raw budget (exit 1); this is preserved as a real observation, not tuned away. The script is explicitly not a plugin-level UI SLO. See `docs/PERFORMANCE.md`.
- Known limits: overview cost grows with the number of backups because it calls state inventory and the backup list; handoff excludes binary/non-text extensions by category; there is no high-risk pre-write auto-snapshot hook beyond editor history and the manual full snapshot; 100-project daily use (G2), handoff import/verification and P3 remain out of scope.

## Fork distribution audit (2026-10-20)

- Fork state: source version 0.1.18, last published prebuilt `v0.1.16`, npm unpublished. The default host is DSH `0.2.1-rc.2`, and `0.2.0-rc.2` remains covered; there is no separate alpha trial line.
- On 2026-10-20, `pnpm verify` exited 0 at `abacaa3`: ESLint, TypeScript, the five asset parity checks, the DSH boundary audit, the release tests (25/25), the upstream-update tests, 56 test files / 561 tests, and the build. The earlier `f1f57e4` audit had 24 release tests; the added case is the self-contained fork-source preflight fixture.
- Targeted suites: `workspace-safety.test.ts` 8/8, `file-activity.test.ts` 22/22 (including the live-refresh decision), and `release.test.mjs` 25/25. The same release suite also passes in a depth-1 clone with no `main` ref (24 pass, 1 skipped because the upstream tag is absent), which is the shape of an Actions PR checkout.
- Isolated `DSH_HOME` installs succeeded for both the source-built 0.1.18 tarball and the published `v0.1.16` tarball. The 0.1.18 GitHub asset and the npm package both return 404.
- Pinned upstream sets: Oh Story 0.9.0 (`74080143dd1a`, 13 Skills / 7 Roles / `agents_version` 36), Drama 0.9.0 (`dafe80ee390e`, 11 Skills), NovelToGame 0.6.0 (`7758caa8d957`, 7 Skills) and video-recap 0.6.2 (`5785c33d8b51`, 7 Skills, 3 user-invocable).
- On 2026-10-20, the packaged smoke `pnpm test:dsh` exited 0 on DSH `0.2.1-rc.2` at commit `03eadba` (the path fix landed in `d87ae36`), reporting `"ok": true` with 13 Oh Story / 11 Drama / 7 NovelToGame Skills, 3 user-invocable video entries, `roleToolE2e: true` and `comfyuiToolE2e: true`. `pnpm test:dsh:rc` on DSH `0.2.0-rc.2` also exited 0 at `03eadba` with `"ok": true` and the same coverage. The later release-preflight and warning-only smoke changes do not alter the smoke path. The run acknowledges the Host's product preview notice through the settings Remote before the browser opens (`previewNotice: "acknowledged"`); the paid real-provider run (`pnpm test:dsh:real`) was not run in this audit and is not claimed as passing.
- Windows harness fix: `tmpdir()` returns the 8.3 form (`C:\Users\ADMINI~1\...`), and installing the Host under it made a settings write fail with `dsh: profile reload requires the root Include entry` because Host modules were resolved through both the short and long paths. The smoke now resolves the temporary directory with `realpathSync.native` before creating its root. Reinstalling the Host under the long temp path makes the same write succeed; the diagnostic is not a plugin defect.
- Known tooling debt outside the `pnpm verify` gate: `scripts/native-dsh-smoke.ts` has 41 pre-existing type errors under `tsc -p tsconfig.lint.json --noEmit`.

## 0.1.18 release evidence (inherited from the upstream release line)

0.1.18 fixes the plugin-owned P2/P3 findings left by the 0.1.17 new-user audit. Upstream Skill pins, the default host and the paid-provider surface are unchanged from 0.1.17.

### Local evidence

- Fixed findings:
  - The bundled Jin Ping Mei example (18+) is reachable from the welcome card before any creative work.
  - The empty 视频 state runs the runtime check.
  - The game preview probe reads the build on the page's own origin. It no longer reports a false 「预览载入失败」 beside a working game.
  - The drama Python floor follows the bundled scripts' declared 3.9; video stays 3.10.
  - The file tree re-lists the workspace while a Session runs.
  - Game project names drop the brief label, dash and wrapping 书名号.
- New unit tests cover the preview status rules, the same-origin probe address, project-name cleanup, the empty-video runtime check, and the drama Python floor checked against every bundled script's `MINIMUM_PYTHON`.
- The packaged smoke covers the example entry, the loaded preview status across the loopback-alias isolation, the empty-video runtime check, and the absence of a stored workspace layout after the example visit.
- On 2026-10-19, `pnpm verify:release` passed on the merged source (`4648ca2`): lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 198 unit/contract tests across 25 files, and the build. Packaged Chrome on DSH `0.2.1-rc.2` and `0.2.0-rc.2` returned `"ok": true`.
- An independent review found no blockers. Its should-fix and nit findings were fixed before merge: the error flickering during quiet refreshes, the in-flight flag race, the stored layout choice, and the ARIA role.
- The live file-tree refresh has no automated test, because the fixture model starts no long-running writing Role.

### Release gates

- **Local aggregate acceptance:** passed 2026-10-19.
- **New-user audit and paid provider:** not rerun. 0.1.18 changes only Browser workbench surfaces and host preflight floors. The 0.1.17 evidence below still applies to Skills, Roles and provider behaviour.

## 0.1.17 release evidence (inherited from the upstream release line)

### Local evidence

- Oh Story 0.9.0 (`74080143dd1a`), 13 Skills, 7 Roles and `agents_version` 36; NovelToGame 0.6.0 (`7758caa8d957`), 7 Skills. Both were synced from clean clones of the release tags. Drama 0.9.0 (`dafe80ee390e`) and video-recap 0.6.2 (`5785c33d8b51`) keep their pins. Upstream's new `story-setup/scripts/merge-project-instructions.py` is excluded by the synchronizer and rejected by parity.
- Between DSH `0.2.1-alpha.4` and `0.2.1-rc.2`, every `@deepseek-ai` package the plugin imports has byte-identical type declarations, and every DOM selector the packaged smoke uses is still present.
- The candidate (`ba64b81`) passed clean-source `pnpm verify:release`: lint, typecheck, four parity checks, the DSH boundary, release and upstream-update tests, 179 unit/contract tests and the build. Packaged Chrome on both DSH `0.2.1-rc.2` and `0.2.0-rc.2` returned `"ok": true`.

### New-user audit

- Four personas (short story, long-form serial, short drama, game/video) used the packed candidate on a fresh DSH `0.2.1-rc.2` home, following the README install, with a real DeepSeek model. Each completed its main task: an 8052-character short story, a book opening with 5 chapters, a 60-episode outline with the first three scripts, and a playable five-ending game from a user-written story. Output quality scored 4.0–4.6. There were no P0 findings.
- The audit found four plugin defects, all fixed before release:
  - The bundled require-based checkers failed under the package's ESM type. This affected short-story design, outline contract, deslop detection and the chapter check.
  - Short stories at the workspace root never showed in the 小说 workbench.
  - Drama and game workspaces opened on an empty 小说 tab.
  - The welcome card implied that adding a folder came first.
- The build now runs a bundled checker and fails if it cannot load. The rebuilt candidate was re-checked on a fresh DSH `0.2.1-rc.2`: the short-story workspace shows 小说 · 短篇, and a drama-only workspace opens on 短剧 before and after a reload.
- Findings that belong to the DSH host are recorded for upstream follow-up rather than claimed as fixed: stop not cascading to subagents, the native folder picker's missing page feedback, English progress, and token-only usage. So are findings that belong to the upstream Skills: long first-turn latency, short chapters, and editing on a vague request without asking first.

### Paid provider

- On 2026-10-19, `pnpm test:dsh:real` on the fixed source (`bac50b1`) passed on DSH `0.2.1-rc.2` with `deepseek-official/deepseek-flash`. Both review Skills resolved to the installed plugin. There were 2 Role calls, and both required Roles returned successful, non-empty results. Story and drama produced 130 and 66 durable events, and the project digest remained unchanged. The operator-authorized credential was read from a 0600 temporary file and never appeared in logs.

### Release gates

- **Local aggregate acceptance:** passed 2026-10-19. This is the full `pnpm verify:release` with packaged Chrome on `0.2.1-rc.2` and `0.2.0-rc.2`, repeated on the final source after the audit fixes.
- **New-user audit:** passed 2026-10-19. No P0 findings, and every plugin-owned P1 was fixed and re-verified on DSH.
- **Paid provider:** passed 2026-10-19. Native Story and Drama review succeeded, with both required Roles returning results.

## 0.1.16 release evidence

### Local evidence

- Oh Story 0.8.6 (`86a8000cc890`), 13 Skills, 7 Roles and `agents_version` 35: all 365 bundled files pass parity. Author-memory resources belong to the long- and short-form writing Skills; the ignored local ZIP is excluded by the synchronizer and rejected by parity. Drama 0.9.0 (`dafe80ee390e`), NovelToGame 0.5.0 (`bf0ffbc0cedf`) and video-recap 0.6.2 (`5785c33d8b51`) retain their reviewed pins.
- The first local aggregate command encountered unrelated old checkouts under `.claude/worktrees/` during ESLint. Verification uses a clean export of committed source; no local checkout or lint exclusion was changed to hide a source failure.
- The first alpha.4 browser run exposed the obsolete global-single-blank-session assumption. The test now binds the welcome guide to its selected Session ID and checks that Session's blank state and canonical default-workspace path.

- A later alpha.4 run reached streaming Todo geometry but encountered an invisible auxiliary tail node. The smoke now measures the last visible semantic row in its own flow and checks its full viewport/Composer bounds and padding in one snapshot; product CSS and visibility thresholds are unchanged.

- On 2026-10-16, the clean-source `pnpm verify:release` completed successfully: lint, typecheck, four parity checks, the DSH boundary, 16 release tests, 3 upstream-update tests, 179 unit/contract tests across 23 files and the build. Packaged Chrome on both DSH `0.2.1-alpha.4` and `0.2.0-rc.2` returned `"ok": true`, with Role streaming, mixed composition, ADV save/restore, compact 500 px layouts and 20-writer atomic CAS enabled. Main and tag workflows repeat the full suite on the final submitted source.

### Paid provider

- On 2026-10-16, `pnpm test:dsh:real` against the packed runtime from `44b9b7e` passed on DSH `0.2.1-alpha.4`, using `deepseek-official/deepseek-flash`. Both `story-review` and `short-drama-review` resolved to the installed plugin. The Session logs contain 3 Role calls; the two required Roles (`story-explorer` and `consistency-checker`) each returned a correlated, non-error, non-empty tool result. Story and drama produced 109 and 68 durable events respectively; the project digest remained unchanged.
- This is paid review/Role compatibility evidence. The README browser GIFs remain the 0.1.13 recordings, and no new paid media production is claimed. The temporary credential stayed outside the repository, was not exposed in DSH logs, and its local file was removed after the run.

### Release gates

- **Local aggregate acceptance — PASSED 2026-10-16:** full `pnpm verify:release`, with successful packaged Chrome on alpha.4 and rc.2.
- **Paid provider — PASSED 2026-10-16:** native Story/Drama review and both required Role results on alpha.4; the separately recorded browser integration uses the fixture provider.

## 0.1.15 release evidence

### Local evidence

- Oh Story 0.8.5 (`2cf7be61b139`): synchronized from a clean detached worktree of the `v0.8.5` tag, so a locally excluded `skills/story-long-analyze.zip` in the neighbouring checkout is not bundled; parity passes against that worktree (365 files, 13 Skills, 7 Roles, `agents_version` 34). The upstream author-memory transaction suite and all 42 writer-pipeline tests pass on the tag.
- Issue #61 reproduction against the bundled scripts in the DSH single-book layout (workspace is the book root): 20 active global `prose_style` habits of about 40 characters each. The 0.8.4 `query` returns 8 items and omits 12; the 0.8.5 `query` returns 16 items with `lines`, omits 4 and reports each omission in `omitted_summaries`. `build_writer_prompt.find_workspace` recognises both the single-book layout and a book under `长篇/`.
- On 2026-10-10, `pnpm verify:release` completed against the release source: lint, typecheck, all four parity checks (Oh Story 0.8.5, Drama 0.8.1, NovelToGame 0.5.0, video-recap 0.6.2), the DSH boundary, 16 release checks, 3 upstream-update checks, 173 unit/contract tests across 23 files and the build; packaged Chrome result JSON reported `"ok": true` on DSH `0.2.1-alpha.1` and `0.2.0-rc.2`.
- No plugin source changed in this release; the diff under `packages/knowledge` is 35 bundled Oh Story files plus the manifest.

### Release gates

- **Local aggregate acceptance — PASSED 2026-10-10:** `pnpm verify:release` with both alpha and rc.2 result JSON reporting `"ok": true`.
- **Credentialed browser demos and paid provider — NOT RERUN:** no `DEEPSEEK_API_KEY` run was made for 0.1.15; the fixture provider does not exercise a real writer receiving the larger author-memory block.

## 0.1.14 release evidence

### Local evidence

- video-recap-skills 0.6.2 (`539168622918`): parity passes against a fresh `v0.6.2` checkout. The upstream groups touched by 0.6.2 pass unchanged: voiceover 161, script 128, orchestrator 464 with 9 skipped. Two orchestrator files need Python 3.10 and were not run on the Python 3.9 host.
- On 2026-10-08, `pnpm verify:release` completed against the final release source: lint, typecheck, all four parity checks (Oh Story 0.8.4, Drama 0.8.1, NovelToGame 0.5.0, video-recap 0.6.2), the DSH boundary, 16 release checks, 3 upstream-update checks, 173 unit/contract tests across 23 files and the build; packaged Chrome result JSON reported `"ok": true` on DSH `0.2.1-alpha.1` and `0.2.0-rc.2`.
- The packaged smoke now also drives the infinite canvas: background drag pans without changing node coordinates, the wheel changes zoom, and Fit frames every node after panning and zooming. A separate exploratory Chrome run against the packaged plugin checked 19 canvas behaviours, including cursor-anchored zoom, negative node coordinates, selection centring, keyboard follow, resize stability and the compact layout, and captured every Production tab in light and dark mode.
- The `Upstream Updates` workflow ran on GitHub against `main` both as a dry run (reporting video-recap 0.6.2 before the sync merged) and as a real run after the sync (`No new upstream versions.`, no issue opened).

### Release gates

- **Local aggregate acceptance — PASSED 2026-10-08:** `pnpm verify:release` with both alpha and rc.2 result JSON reporting `"ok": true`.
- **Credentialed browser demos and paid provider — NOT RERUN:** no `DEEPSEEK_API_KEY` run was made for 0.1.14; the README GIFs are unchanged from 0.1.13 and do not show the new canvas or status pills.

## 0.1.13 release evidence

### Local evidence

The following evidence has been reproduced while preparing the pinned asset updates:

- Drama Skills 0.8.1: 11 bundled selftests and 12 character voice-reference tests pass; 33 edit measurements include a real static-image FFmpeg composition.
- video-recap-skills 0.6.1: the unchanged upstream orchestrator suite passes all 495 tests and video-reference passes all 107 tests (602 total, with no skipped or relaxed case); the focused QC contract subset contains 52 passing cases. The run used an isolated copy of the already-cached Evermeet FFmpeg 8 build with freetype, harfbuzz and libass, so the `drawtext` path was exercised rather than waived.
- NovelToGame 0.5.0: the ADV lint traverses 401,810 choice states and 16 endings; a real browser route reaches the good ending.
- On 2026-10-03, `pnpm verify:release` completed successfully against the final local source state: lint, typecheck, every parity and DSH-boundary check, all 13 release checks, all 170 unit/contract tests across 22 files, and the final build passed.
- The same aggregate run emitted successful packaged Chrome result JSON on DSH `0.2.1-alpha.1` and `0.2.0-rc.2`. It covers Session/tool/Role streaming, 13 Story Skills, 11 Drama Skills, 7 game Skills, 3 user-invocable video Skills, the ADV age gate and quick save/load, video source/edited/final views, the 20-writer CAS race, and final-source mixed composition behavior: an explicitly selected `交付/EP001/` IMG still overrides an available video, the first source selector is visible and at least 100×20 px at the 500 px viewport, and the sequence has no horizontal overflow.
- A paid DSH `0.2.1-alpha.1` observation with `deepseek-official/deepseek-flash` passes both review flows: 2 required Role calls, 86 durable story events, 64 durable drama events, and an unchanged combined project digest. This observation does not claim to be a paid rerun of the exact final release source.
- A separate paid DSH `0.2.1-alpha.1` browser run with `deepseek-official` passed on 2026-10-03 and rendered all four Story, Drama, Game and Video GIFs. It exercised the ADV quick save/load path, the compact 500 px game view and the 20-writer CAS race. The paid path intentionally reports `mixedStaticComposition`, `agentWriteStreaming` and `roleToolE2e` as false; those contracts are covered by the fresh final-source fixture run and the independent paid provider review above, not attributed to this demo. The paid browser package predates the final compact-CSS adjustment, so it is provider-plus-four-workbench compatibility evidence rather than exact-final-CSS verification.

### Release gates

- **Local aggregate acceptance — PASSED 2026-10-03:** `pnpm verify:release` completed with both alpha and rc.2 result JSON reporting `"ok": true` after all deterministic checks.
- **Credentialed browser demos — PASSED 2026-10-03:** the paid all-workbench run returned `"ok": true` and rendered all four GIFs, subject to the coverage and final-CSS boundary stated above.
- **Public channels — PASSED 2026-10-03:** [source-bound recovery attempt 2](https://github.com/zenstory-ai/oh-story-dsh/actions/runs/37141721746/attempts/2) completed `verify-public` with `{"github":"SUCCESS","npm":"SUCCESS","version":"0.1.13"}` after anonymous byte comparisons, npm integrity verification and an isolated public install. An independent local invocation returned the same result.

The original tag workflow passed the full release suite and published GitHub
assets, but its relative npm tarball argument failed. The recovery reused that
same producer artifact; neither the tag nor public assets were changed. npm
accepted the package on recovery attempt 1; its metadata was briefly unavailable
while processing, exposing a verifier null-handling bug. After the exact public
integrity became available, attempt 2 reported `skip-exact` rather than publishing
again and passed the complete public verification. The main verifier now rejects
missing metadata into its existing bounded wait, with a red/green regression.

The [public manifest](https://github.com/zenstory-ai/oh-story-dsh/releases/download/v0.1.13/RELEASE-MANIFEST.json)
binds the unchanged package to source
`f207fa92863bd3626b8ee6bd7b5ad30762ef205c`. npm provenance identifies the recovery
workflow/main invocation, not the original tag-build invocation; the manifest,
original producer proofs and exact protected-main CI independently bind package
source. See [the recovery process](RELEASING.md#one-time-0113-npm-recovery).

## Test architecture

| Layer | Command | Coverage |
| --- | --- | --- |
| Deterministic quality gate | `pnpm verify` | ESLint, TypeScript, pinned asset hashes/catalogs, DSH boundary audit, unit/component tests, Host/Browser build |
| Cordis Context contracts | `pnpm test:contract` | Real Context/Fiber/provide/inject topology for cross-scope service access; leaf runtimes remain deterministic fakes |
| Cross-platform gate | `pnpm verify:portable` | Type, asset, unit and build behavior on macOS and Windows |
| Packaged DSH integration | `pnpm test:dsh` | Deterministic correctness gate for build, npm tarball, profile installation, official DSH Web startup, Session APIs, skill catalog, workspace routes, Role execution and Chrome UI |
| Real provider | `pnpm test:dsh:real` | Paid provider-compatibility observation for the official DeepSeek model, durable Agent completion, Oh Story Role calls, fiction review, short-drama review, read-only project digest and credential redaction |
| Release candidate | `pnpm verify:release` | Deterministic gate plus packaged DSH integration before tarball creation |

The deterministic packaged Role path is part of the correctness gate. The paid real-provider layer is intentionally excluded from Pull Request CI because model, provider and network behavior are not deterministic. It is available as a manual GitHub Actions compatibility observation and requires the repository Secret `DEEPSEEK_API_KEY`; a credential-based skip is not a passing provider result.

`pnpm test:contract` is the focused developer entry point. The same `*.contract.test.ts` files are discovered by `pnpm verify`, so they remain mandatory in the normal Pull Request quality gate.

## Automated coverage

| Area | Evidence |
| --- | --- |
| Capability catalog | Native DSH Session exposes 14 Oh Story Skills, 12 Drama Skills, 5 NovelToGame Skills, and the 2 user-invocable video Skills (`video-recap` and `video-reference`), all verified to resolve from `@dsh-miaowu/dsh/lib/` |
| Upstream integrity | Four `manifest.json` checks verify pinned commits, catalogs, per-file SHA-256 hashes, excluded scrapers and standalone dashboards, all 7 scripted-Skill Drama selftests (bytecode-free), the five `EP001` demo documents, NovelToGame's 5-Skill example-free bundle, and `video-recap` + `video-reference` parity |
| Plugin boundary | Recursive source and bundle checks confirm all `@deepseek-ai/*` imports remain inside `@dsh-miaowu/dsh` |
| Release integrity | Release identity (repository, package and tarball prefix) is derived from the fork package; stable tags are `miaowu-vX.Y.Z`; the fork-source preflight rejects upstream `v*` tags and commits lacking the fork entry point or `main` ancestry; the upstream-only recovery workflow is absent from this branch (`release.test.mjs`) |
| Workspace safety | Unit tests cover Host/`Origin`/Fetch Metadata checks, `welcomeGuide` config endpoints, and media allowlists; packaged Chrome verifies traversal rejection, session-scoped reads, HTTP byte ranges, atomic CAS writes, and generated-game CSP script blocking |
| Editor concurrency | Versioned `GET`/`PUT` rejects stale saves; Chrome edits, saves, re-reads, resolves conflicts, and restores a real workspace file |
| File following | Tests cover DSH Step location data, nested running calls, streamed write/edit previews, pre-dispatch calls, creative path classification, periodic live workspace refreshes, and workbench switching |
| Markdown & JSONL | Component tests cover tables, task lists, fenced code, hidden HTML comments outside code, inert raw HTML, safe external links, and line-indexed JSONL summaries with per-line parse isolation |
| Workbench & tab controls | Unit and Chrome tests cover creative-project detection, blank-Session `WelcomeGuide` dismissal (`cordis.patch.yml` `welcomeGuide: false`) and `Plugins → @dsh-miaowu/dsh` re-enablement, collapsing back to stock DSH per workspace, and hiding/restoring individual workbench tabs per workspace across Sessions and reloads |
| Conversation ownership | Native smoke runs a workspace with no creative project, asserts DSH's own conversation layout survives, watches the first Agent-written creative file hand the layout over, and requires the collapsed choice to hold in a new Session of the same workspace |
| Three-column layout | Native DSH Chrome smoke checks ordered tree/editor/Chat geometry and minimum usable widths |
| Composer stability | Browser checks run `scrollIntoView()` and verify dynamic Composer clearance across wide, medium, and 500 px compact layouts |
| Dual workbench | Native smoke switches `小说` / `短剧`, opens all five creator-first document types, and exercises Markdown preview and source editing |
| Game Studio | Native smoke verifies Preview-left / Chat-right layout, isolated loopback-alias `localStorage` save/load across two workspace games (`smoke-game` and `smoke-game-alt`), explicit `载入新版本`, state preservation across tab/Chat/workbench switches, fullscreen focus return, 500×900 `制作 / 对话` switching, creative canvas editing, and the absence of any parallel QA tab |
| Compact Game Studio | Chrome runs the game-specific surface at 500×900, checks tab/tabpanel relationships and horizontal containment, enters a Composer draft in Chat, returns to the same live game state, and emits screenshot evidence |
| Video Studio | Unit and smoke tests cover project discovery, high-volume directory exclusions, segmented narration and preserved original-audio projection, validated source-range jumps, source/edited/final switching, explicit new-version loading, CAS narration edits, and host runtime preflight |
| Short-drama production | Unit and Chrome tests cover five-document parsing, `EP001` ↔ `EP002` episode isolation, infinite-canvas pan/zoom/fit/keyboard movement, cross-episode media reuse, prepare-only `/short-drama-produce` dispatch, Queue removal and active-Turn cancellation, `dispatched_unknown` handling, mixed still/video `/short-drama-edit` composition, and 500 px layout bounds |
| Media adapters | Unit tests pin the five bundled adapters against upstream `provider_adapters.py` and `builtin-providers.md`, verify `seedance`/`minimax-h3` default `reference_audio` admission versus explicit `reference_roles` on custom configs, and confirm preflight endpoints expose variable presence only |
| Agent production intents | Packaged smoke executes `oh_story_production` in a live DSH turn, renders its compact tool card, and replays semantic target focus without granting cosmetic canvas control |
| Roles and hooks | Real Cordis Fiber contract tests and packaged DSH runs verify `oh_story_role` dual-shape child activation, `oh_story_bundled_reference` allowlist reads and shadow rejection, outline pre-write guards, `chapter-extractor` write fencing, and Tracking reminders |
| Fork state services | Unit and route tests cover search, history/rollback, tasks, backup, foreshadows, bookshelf, vault, diagnostics, continuity, fleet, consistency, and audiobook state: schema contracts, confirmed-only writes, CAS conflicts, redaction, and the absence of host-state writes |
| Package contents | Build and tarball checks confirm all five knowledge sets (`oh-story`, `drama`, `novel-to-game`, `video-recap`, `dsh-miaowu`), CommonJS checker compatibility, metadata, and license are packed while excluding tests, upstream examples, scrapers, and standalone dashboards |

`pnpm verify` discovers all `*.test.ts`, `*.test.tsx`, and `*.contract.test.ts(x)` files automatically rather than relying on hardcoded test counts.

The gate discovers all `*.test.ts` and `*.contract.test.ts` files. Coverage claims below are tied to executable behavior, not a manually maintained test-count snapshot.

## Contract evidence matrix

| Product contract | Deterministic evidence required on every PR | Credentialed observation |
| --- | --- | --- |
| `oh_story_role` service scope | Real Cordis Fiber contract tests plus packaged parent Agent → Role child → parent result flow | Official DeepSeek model follows the complete review workflow |
| Chat anchor clearance | Chrome performs `scrollIntoView({ block: "end" })` in wide, medium and compact layouts and checks the target remains above the Composer | None; provider behavior is irrelevant |
| Workspace and mutation hooks | Unit tests resolve named Agent services; packaged DSH exercises Session routes and native tool execution | Real projects remain read-only during review |
| Provider compatibility | Not used as deterministic correctness evidence | The Real Provider workflow must report `EXECUTED_AND_PASSED`; `SKIPPED_NO_CREDENTIAL` is not a pass |

## Native DSH Web audit

`pnpm test:dsh` sets up an isolated DSH home and profile, packs `@dsh-miaowu/dsh`, installs the tarball via `dsh plugin --profile web add`, and launches official DSH Web against a local Anthropic-Messages-compatible fixture server (redirecting DSH's first-use Documents folder into the temp root so nothing touches the real home directory). It stages the pinned Oh Story (`让你管账号，你高燃混剪炸全网`) and Drama Skills (`让你管账号`) sample workspaces alongside two test workspace games (`smoke-game` and `smoke-game-alt`) and a `smoke-recap` video project. The Chrome suite verifies:

- 14 Oh Story Skills, 12 Drama Skills, 5 NovelToGame Skills, and the 2 user-invocable video Skills (`video-recap` and `video-reference`), all loaded from the installed plugin bundle;
- Session-scoped workspace reads, a 20-writer atomic CAS race, stale-write rejection, and path-traversal rejection;
- allowlisted media discovery, read-only byte-range streaming, and media traversal rejection through the active Agent `FileSystem`, using two 941×1672 keyframes and a 5-second 704×1280 seekable MP4;
- malformed project metadata isolation without breaking workspace loading;
- Browser module loading and official UI slot registrations (`shell.overlay`, `plugins.bundle.config`, `tool.call.toolview`);
- streamed `write` tool following in the file tree and editor across DSH's pre-dispatch window, disk reconciliation, human-draft conflict protection, and Chat file-link navigation;
- end-to-end `oh_story_role` execution (`narrative-writer` child reading a pinned `story-setup` reference via `oh_story_bundled_reference` and returning to the parent Session);
- first-launch `WelcomeGuide` rendering on blank default-workspace Sessions, 500 px viewport containment, persistent dismissal into `profiles/web/cordis.patch.yml` (`welcomeGuide: false`), re-enabling from `Plugins → @oh-story/dsh`, and automatic retirement once a conversation starts;
- per-workspace **Workbench settings** tab hiding, last-tab protection, Session A/B/A sharing, reload persistence, workspace isolation, and **Show all** restoration, alongside collapsing and reopening the whole workbench;
- `小说` / `短剧` switching, recursive directory trees, five-document exclusivity, and safe Markdown preview (including hidden HTML comments outside code);
- `游戏` live iframe input, CSP inline-script blocking, loopback-alias `localStorage` save/restore, explicit new-build loading, runtime preservation across tab/Chat/workbench switches, 500×900 `制作 / 对话` switching, creative canvas keyboard movement, and no QA tab;
- `视频` empty-state runtime preflight, source/edited/final switching, segmented narration navigation, and explicit new-version loading;
- two isolated short-drama episodes (`EP001` ↔ `EP002`), infinite-canvas pan/zoom/fit and node dragging, cross-episode media-library reference picking, prepare-only `/short-drama-produce` dispatch, Queue removal and active-Turn cancellation, late partial-batch backfill, `oh_story_production` focus replay, and mixed still/video `/short-drama-edit` assembly;
- desktop and 500 px three-column geometry, fixed Composer positioning during long-reply scrolling, and bottom-anchor clearance.

Setting `OH_STORY_GAME_E2E_DIR` or `OH_STORY_DRAMA_E2E_DIR` writes fresh browser screenshots during the run. `pnpm demo` (with `pnpm demo:{story,drama,game,video}` filters) records the four README showcase animations from official DSH Web using `DEEPSEEK_API_KEY` and `ffmpeg`, or from local fixtures when `OH_STORY_DEMO_MOCK=1` is set; credentials stay process-only and are redacted from logs.

## Real DeepSeek observation

The 2026-10-03 compatibility observation used `deepseek-official/deepseek-flash` against a packed plugin on DSH `0.2.1-alpha.1`, with `~/.agents` isolated so both review Skills resolved to the packed plugin:

- `story-review` and `short-drama-review` completed with 2 required `oh_story_role` calls in total;
- the story Session recorded 86 durable events and the drama Session recorded 64;
- both sessions produced durable assistant output;
- the combined fiction/short-drama project digest remained unchanged;
- the API credential did not appear in captured DSH logs.

Event totals are observations, not fixed assertions. This run establishes provider compatibility for the tested packed state; because later local release edits may exist, it is not represented as a paid rerun of the exact final release source. The separately recorded credentialed all-workbench browser/demo run passed with its stated coverage and final-CSS boundary.

## CI workflows

- `.github/workflows/ci.yml`: Ubuntu quality gate, macOS/Windows portability, then packaged DSH Web integration.
- `.github/workflows/real-provider.yml`: manual paid compatibility observation with separate credential-preflight and real-test jobs. The always-running summary distinguishes `EXECUTED_AND_PASSED`, `EXECUTED_AND_FAILED`, `SKIPPED_NO_CREDENTIAL`, `PREFLIGHT_FAILED` and `PROVIDER_JOB_NOT_COMPLETED`. Only `EXECUTED_AND_PASSED` succeeds; missing credentials, preflight failures, cancellations and abnormal skips deliberately fail the workflow instead of producing a green non-result.
- `.github/workflows/release.yml`: tagged release gate, `.tgz` artifact upload, GitHub Release creation and npm publication with provenance.

## Commands

```bash
pnpm verify
pnpm test:contract
pnpm test:dsh
pnpm verify:release
DEEPSEEK_API_KEY_FILE=/path/to/key pnpm test:dsh:real
DEEPSEEK_API_KEY=... pnpm demo
pnpm pack:release
```

## Issue classification (P0/P1/P2)

Every workbench defect found during review or native smoke is filed with one of
three severities; the class decides whether a release or PR can proceed:

| Class | Definition | Gate |
| --- | --- | --- |
| **P0** | Data loss or corruption: a save path silently drops the creator's text, a rollback/restore returns wrong content, version preconditions are bypassed, a backup restores into an existing path, or `.oh-story/` state is written outside the workspace containment boundary. Also any path that breaks the editor's atomic `replaceIfVersion` guarantee or lets a request escape `fs.contains`. | Blocks release; must be fixed and covered by a deterministic unit test before the change merges. |
| **P1** | Functional regression of a shipped contract: search line/offset jumps point at the wrong line, history diff shows wrong content, candidate confirm/apply loses confirmed products, resume returns the wrong checkpoint, an AI-written file no longer hands the layout over, compact 500px clipping, or a knowledge manifest hash mismatch. | Must be fixed in the same phase; a regression test is required when the contract is deterministic. |
| **P2** | Polish and maintenance debt: index.tsx exceeding the 900-line guidance, hard-coded values that should be named constants, a duplicated state table that could drift from the server, missing docs for a new route, or an unexercised native-smoke assertion. | Tracked in the backlog; does not block the phase, but must be listed in the phase summary. |

The taxonomy is applied during the phase verification pass (`pnpm verify` plus
the workbench chain checklist below). A green `pnpm verify` is necessary but not
sufficient: any checklist item with no deterministic evidence is filed as at
least P1 unless explicitly deferred with a reason.

## Workbench chain checklist

Each phase extends this checklist; every row must be answered with real evidence
(a test name, a command output, or an explicit deferral with reason) before the
phase commit. Rows marked 🔒 are enforced by `pnpm verify`.

| Chain | Check | Evidence |
| --- | --- | --- |
| Editor save | PUT /oh-story/file accepts only a matching baseVersion; stale writes fail 412 🔒 | `workspace-seam.test.ts` (mapFsError), native smoke 20-writer CAS race |
| Version history | Save appends a deduped snapshot (≤50/file); history list/version content accurate 🔒 | `history.test.ts` (save→snapshot→list, trim) |
| Rollback | Restore uses CAS on the current version; stale baseVersion → 412; rollback re-snapshots and audits 🔒 | `history.test.ts` (rollback success/412/404) |
| Audit | Every accepted editor save and every rollback appends to `.oh-story/audit.jsonl`; agent-direct writes are out of scope (documented) 🔒 | `history.test.ts` (audit entries) |
| Annotations | Create/delete/re-anchor; quote moved → `moved`, removed → `stale`; invalid line range → 400 🔒 | `history.test.ts` (reanchor moved/stale) |
| Search | Line-level index under `.oh-story/index/`; lazy version refresh; hits carry 1-based line + char offset; CJK + pinyin channels; 100k chars < 2s 🔒 | `search.test.ts` (15 cases incl. pinyin + perf smoke) |
| Analysis | 拆文库 → structured sidecar (entities/relations/timeline/foreshadows/scenes) with exact evidence line numbers; export/query; idempotent parse 🔒 | `analysis.test.ts` (11 cases incl. hand-counted lines) |
| Worldbuilding | `worldbuilding` skill listed/invocable; Phase 2 `设定/` output paths and story-architect contract pinned by parity 🔒 | `check-dsh-miaowu-parity.ts`, `skill-provider.test.ts` |
| Candidate staging | propose → confirm → apply(file committer CAS) / reject / amend; unconfirmed apply → 409; idempotent replays; confirmed products survive run failure 🔒 | `tasks.test.ts` |
| Run/step/resume | Run/step legal transitions; checkpoint store/read; resume returns most recent paused/failed run with checkpoint 🔒 | `tasks.test.ts` |
| Backup | bundle/snapshot/full with hash/counts; restore-as-new never overwrites; offline import; backup→tamper→restore regression 🔒 | `backup.test.ts` (15 cases) |
| Foreshadow loop | planned→planted→resolved state machine; reminders by chapter; snooze suppression; A3 sidecar import idempotent 🔒 | `foreshadows.test.ts` (11 cases) |
| Bookshelf | Scan discovers novel/drama/game/video roots; archive/restore; 30-day recycle + purge-expired; content never touched 🔒 | `bookshelf.test.ts` (18 cases) |
| View registry | registerFileViewer/match priority/detect/catch-all; editor 「视图」 tab only when a viewer matches 🔒 | `workbench-viewer.test.ts` |
| Layout | Split state machine (clamp/sanitize/serialize); float geometry clamped; session-isolated persistence sanitized 🔒 | `workbench-layout.test.tsx` |
| Vault | Off by default; enable gate; AES-GCM roundtrip; tamper detection; rotate invalidates old ciphertext 🔒 | `vault.test.ts` (19 cases) |
| Knowledge parity | All five manifests hash-matched; new self-owned skills update `manifest.json` and pass `assets:check` 🔒 | `pnpm assets:check` |
| Release size | Browser bundle stays inside the 600 KB budget 🔒 | `pnpm build` (client.js size guard) |
| Native smoke | Chrome: 500px non-clipping, float/dock, layout persistence across Sessions, workbench claim rule | `pnpm test:dsh` (CI) |


## 2026-12-09 小说加固 S2–S5 审计

- **范围**：台账一致性规则（S2）、收尾链门禁（S3）、拆书质量评估（S4）、交付格式（S5）。S1 状态台账已在 2026-12-08 单独交付。
- **本地门禁**：最终 `pnpm verify` 退出 0，141 个测试文件 / 1441 用例通过，lint、两套 tsc、五项资产 parity、DSH boundary、release/fusion/benchmark/analysis-ops/writing-ops/upstream/sync/eval/eval-model/perf 全部通过；浏览器包 565,788 字节（预算 600,000）。
- **S2**：五类确定性规则覆盖死亡角色出场、同章双地点、冲突关系、死亡后事件、别名撞车；台账 evidence 走锚点解析，finding 按 id 去重，snooze 沿用。`rule-violation` 不做关键词判定，active 规则随语义审阅 prepare 下发给模型。真实 `dsh web` 的「一致性」面板读到 P1「角色状态」并展示证据行，无 pageerror/console error。
- **S3**：真实 `dsh web` 中「本章关联」对第 3 章给出 `block`（P1 open + tracking 落后 + 伏笔到期），填写原因覆盖后变 `warn` 并写 `.oh-story/gates/overrides.jsonl`；面板展示覆盖历史。「设定台账」同场冒烟读出 3 实体 / 1 关系 / 1 规则 / 1 事件。写后提醒后续附带即时 gate 结果（不阻断保存）。
- **S4**：`analysis_eval.mjs` 对 3 本本地 e2e 样本可重复输出覆盖、证据密度、可信度、自洽与可迁移性；基线与 Δ 落在 `~/.capy/work/analysis-eval/`，仓库只保留脚本、用例与匿名数字。人工答案清单与 rubric 校准未做，已列为待作者抽样。
- **S5**：真实 `dsh web` 的「发布交付」面板导出 EPUB 3 / DOCX / TXT；`unzip -t` 两份容器无错，EPUB 的 OPF/NAV/XHTML 与 DOCX 的 document.xml/styles.xml 均通过 XML 解析。EPUB 支持可选 PNG/JPEG 封面，产物写 `书/发布/` 且不覆盖。阅读器/LibreOffice 人工打开未做（本机无对应程序），已如实列为未验收项。
- **未完成/待人工**：S1 的 3 本样本草案已生成（`~/.capy/work/analysis-eval/state-drafts/`），但逐本人确认、召回 ≥90% 与六类冲突逐条人工验收仍待作者；S4 的人工最低答案清单与 rubric 校准、S5 的阅读器打开也待人工。GitHub CI 未运行，以上均为本机验证。

## 2026-12-09 小说加固 10 方向切片

- **本地门禁**：`pnpm verify` 退出 0，146 个测试文件 / 1460 用例通过；lint、两套 tsc、资产 parity、DSH boundary、release/fusion/benchmark/analysis-ops/writing-ops/upstream/sync/eval/eval-model/perf 全过；浏览器包 581,062 字节（预算 600,000）。
- **台账草案/版本化**：真实 `dsh web`「设定台账」读出待确认草案（实体 1 / 关系 0）、「应用草案」「驳回草案」按钮与历史版本 1 条；草案文件只落 `.oh-story/state/drafts/`，版本快照落 `.oh-story/state/history/{book}/`，单测覆盖 apply/reject/回滚。
- **全书门禁**：真实 `dsh web` 一次列出 3 章（提醒 3，阻止 0），逐章状态/原因可读；`oh_story_chapter_gate` 省略 chapter 返回全书总览；200 章批量回归 648ms（阈值 4s）。
- **结构化例外**：一致性面板显示「登记例外」，服务端 `confirm: true` + 逐字 quote + 实体存在校验；单测覆盖按实体整条跳过与 400 分支。
- **跨书总览**：真实 `dsh web` 读出 2 本书、1 个跨书同名实体「林远」，标出 `白昼行（dead） / 长夜行（active）` 状态冲突；只读，不写任何文件。
- **留存体检**：真实 `dsh web` 对 3 章给出 38 平均分、3 章需改，并列出开篇/对白/段落/结尾/篇幅原因；评分明确标注启发式、不代表真实读者留存。
- **交付**：元数据/章节范围/卷名单测覆盖；结构兼容矩阵见 `docs/DELIVERY-COMPATIBILITY.md`。阅读器人工打开、epubcheck 仍未执行，保持 ⬜。
- **环境修正**：全局 `dsh` 已是 0.2.2-rc.5，隔离 home6 首次 `npm install` 拉了 0.2.3-alpha.4 peer 依赖导致启动失败；改用 `--legacy-peer-deps` 并显式安装 `dsh-base`/`dsh-web-app@0.2.2-rc.5` 后启动正常。真实 `~/.dsh` 未改动。
- **未完成/待人工**：S1 三本草案逐本人确认、S4 人工答案清单与 rubric 抽样、阅读器/LibreOffice 打开、100 章以上真实书稿的面板滚动体验；GitHub CI 未运行。

## 2026-12-09 全书编舞器 v1

- **本地门禁**：`pnpm verify` 退出 0，148 个测试文件 / 1465 用例通过；lint、两套 tsc、资产 parity、boundary、build 全绿；浏览器包 586,743 字节（预算 600,000）。
- **服务**：`buildBookPlan` 编译 3 章 fixture，门禁提醒、到期伏笔（2 条）与待关闭线索进入逐章任务；`buildBookPlanImpact(1)` 标出第 2/3 章需重跑门禁并带“跨章伏笔回收”原因。
- **路由/导出**：`POST /oh-story/book-plan/export` 无 `confirm: true` 报错；确认后只写 `.oh-story/book-plan/长夜行.md`，写入带 sandbox policy，测试断言路径与内容。
- **真实 `dsh web`**：隔离 home6 的「全书编舞」面板列出 3 章任务（完成 0 / 待办 3 / 阻止 0），「看下游」返回 2 章影响，导出成功并显示 `.oh-story/book-plan/长夜行.md`；无 pageerror/console error。
- **边界**：v1 只编译计划、影响分析与 Markdown 导出，不自动批量改写，也没有断点续跑；影响分析按章节顺序与任务类型估算，不是正文级 diff。

## 2026-12-09 Prose Git v1

- **本地门禁**：`pnpm verify` 退出 0，150 个测试文件 / 1471 用例通过；lint、两套 tsc、资产 parity、boundary、build 全绿；浏览器包 594,130 字节（预算 600,000）。
- **本地测试**：`revisions.test.ts` 4 条覆盖分支创建、章节提交、干净合并、冲突未选择拒绝、选择主稿/分支稿、越界路径与放弃分支；`revisions-view.test.tsx` 2 条覆盖分支列表、冲突选择与空状态。
- **真实 `dsh web`**：隔离 home6「稿件分支」面板读出预置分支 `line-a`，面板新建 `smoke-new` 成功；对 `line-a` 预览得到「可直接合并 0 / 冲突 1」，默认「保留主稿」应用后显示「写入 0，保留主稿 1」，分支状态变「已合并」；无 pageerror/console error。
- **安全边界**：`apply` 必须 `confirm: true`，每个冲突必须显式选 `branch`/`main`，写入前重读主稿比对预览值；分支记录写 `.oh-story/revisions/{book}/`，apply 前不改正文。
- **限制**：v1 按整章选择冲突，不做行级三方合并或冲突块标记；分支 diff 与批注联动未做。

## 2026-12-09 审阅管线 2.0 v1

- **本地门禁**：`pnpm verify` 退出 0，152 个测试文件 / 1476 用例通过；lint、两套 tsc、资产 parity、boundary、build 全绿；浏览器包 598,921 字节（预算 600,000）。
- **本地测试**：`review-pipeline.test.ts` 3 条覆盖规则+语义合并、置信度/优先级、反馈降权与非法原因/未知 key；`review-pipeline-view.test.tsx` 2 条覆盖队列展示与空状态。
- **真实 `dsh web`**：隔离 home6「审阅管线」读出规则 1 / 语义 1（两条 P1，置信度 0.85），点「误报」后反馈数变 1，该条降到另一条之后并显示「已反馈：false-positive」；无 pageerror/console error。
- **安全边界**：反馈必须 `confirm: true`，原因限定四类，未知 key/原因返回 400；反馈只写 `.oh-story/review-feedback.json`，不删除语义审阅记录，不改正文。
- **限制**：v1 是两阶段结果合并与排序，不是抽取→规则→语义→裁判的完整编排；置信度是启发式，未做人工校准基准。
