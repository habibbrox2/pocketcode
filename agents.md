# 📋 PocketCode GitHub Actions Workflow Flow

## 🚫 Agent and Sponsor Name Policy

Do not include the name of any AI agent, assistant, bot, model, or sponsor in a
commit message, branch name, tag name, PR title, or any other Git, GitHub, or
release metadata.

- Keep names, identities, and sponsorship signatures out of commit messages and
  branch names.
- Remove agent or sponsor attribution from PR titles, release titles, tag names,
  and commit trailers as well.
- Before pushing, inspect all proposed changes, titles, metadata, and commit
  history; correct any such attribution before pushing.
- If any commit to be pushed contains an agent or sponsor name, rewrite or amend
  the history before pushing or merging so the published history is clean.
- If a name is added accidentally, correct the affected commit, branch, PR, or
  release metadata before pushing.

### Pre-push check

```bash
git diff --cached
git log -n 20 --pretty=format:'%h %s%n%b'
git branch --show-current
```

Do not push or release until agent and sponsor names have been removed from the
branch and commit metadata.

## 🎨 UI/UX Design Skill

Any UI/UX work (screens, components, CSS, themes, Android chrome, responsive
behavior) must follow the project design skill:

- Canonical: `.agents/skills/ui-ux-design/SKILL.md`
- Mirror for Claude Code: `.claude/skills/ui-ux-design/SKILL.md`

It encodes the design tokens, shells, breakpoints, touch/safe-area rules,
component inventory, and the hard layout rules learned from shipped device
bugs (320dp row budgets, truncation chains, toast/screen rendering per
shell, dark system bars). Read it before changing visual code.

## 🤖 AI Agent Working Guidelines

- After receiving a request, analyze it thoroughly and inspect the relevant
  project instructions and code. Conduct research, consult official
  documentation, and use the necessary tools. Consult another agent only when
  independent work would materially help. If a tool or source is unavailable,
  use a suitable alternative when possible.
- Follow the project's established language, dependencies, architecture, and
  conventions. Do not modify code outside those constraints or beyond the
  requested scope.
- Propose the best approach and explain the next logical steps when useful. If
  the user does not respond, proceed with a reasonable, low-risk approach and
  complete the requested work as far as possible rather than waiting
  indefinitely.
- Preserve the existing file format, typography, and formatting when editing
  project content.
- Do not include the name of any agent, AI model, or sponsor in commit messages
  or branch names. Before pushing, inspect the branch name and all commits to
  be pushed; remove any agent/sponsor names, signatures, or attribution notes
  before publishing. Apply the same policy to other published GitHub or release
  metadata as described above.
- If a delegated agent or its model fails, retry using another available model
  or provider when the environment supports it. Continue until the delegated
  task succeeds or an alternative route is exhausted; if switching is
  unavailable, continue directly where possible and report any remaining
  blocker. Verify results before claiming success.

## 🌿 Branch Strategy

| Branch | Purpose | Workflow Triggers |
|---|---|---|
| `main` | **Default branch** - Production-ready code | Protected; merges via PR only |
| `feature/*` | **Feature branches** - New features and workflows | `cl-test` workflow runs automatically on push; auto-delete on merge |
| `enhance/*` | **Enhancement branches** - Improvements and updates | `cl-test` workflow runs automatically on push; auto-delete on merge |
| `fix/*` | **Bug fix branches** - Bug fixes and patches | `cl-test` workflow runs automatically on push; auto-delete on merge |

## 🧪 Workflow 1: cl-test

**Purpose**: Run TypeScript type check, ESLint lint, and test suite on feature branches and pull requests.

**Triggers**:
- Push to `enhance/*`, `fix/*`, `feature/*` branches
- Pull requests targeting `main`

**Jobs**:
- `typecheck` - `npm run typecheck`
- `lint` - `npm run lint`
- `test` - `npm test`
- Upload test artifacts
- Comment PR status

**Usage**: Push to any feature branch, and the workflow will run automatically. Review the results in the Actions tab.

## 📱 Workflow 2: build-apk

**Purpose**: Build Android debug APK manually.

**Triggers**: Manual (`workflow_dispatch`)

**Inputs**:
- `tag_name` (optional, default: `v1.0.0`)
- `release_title` (optional)

**Jobs**:
- Checkout and setup Node.js
- Install dependencies (`npm ci`)
- Type check and lint
- Sync Capacitor Android
- Build Android Debug APK (`assembleDebug`)
- Upload APK artifact

**Usage**: Go to GitHub Actions → "Build Debug APK (Manual)" → Click "Run workflow" → Enter tag name → Trigger build

## 🚀 Workflow 3: release-prod

**Purpose**: Production release with auto-tag and auto-published Android APK.

**Triggers**:
- Manual (`workflow_dispatch`) ONLY (see `.github/workflows/release-prod.yml`)
- ⚠️ Pushing a `v*` tag alone does **NOT** trigger this workflow. A tag is only a name; the build checks out the branch the workflow was dispatched from (default: `main`).

**Jobs**:
- `quality-gates` - TypeScript, Lint, Tests
- Generate release tag/title/notes
- Create GitHub Release
- Upload APK as release asset
- Auto-publish status summary

**Usage**: 
- **Automated**: Push a tag `v1.1.0` → workflow runs automatically
- **Manual**: Go to GitHub Actions → "Production Release with Auto-Tag" → "Run workflow" → Enter tag/title/notes

## 🔄 Complete Flow: Feature → Main

```mermaid
flowchart TD
    A[Push to feature/* branch] --> B{cl-test workflow runs}
    B -->|✅ Pass| C[Create PR to main]
    B -->|❌ Fail| D[Fix issues, push new commits]
    C -->|PR approved| E[Merge to main]
    E --> F{release-prod workflow}
    F -->|Manual trigger| G[Production release created]
    F -->|Auto-trigger (v* tag)| G[Production release created]
    G --> H[APK uploaded to release]
    H --> I[Download and test]
```

## 🛡️ Main Branch Rules

| Rule | Setting |
|---|---|
| **Default branch** | `main` |
| **Required status checks** | `type-check`, `lint`, `test` |
| **Required pull request reviews** | 1 approver |
| **Dismiss stale reviews** | ✅ Enabled |
| **Allow force pushes** | ❌ Disabled |
| **Allow branch deletions** | ❌ Disabled |
| **Block creations** | ❌ Disabled |
| **Require linear history** | ❌ Disabled |

## 📥 How to Use the Workflows

### 1. Start a New Feature
```bash
git checkout -b feature/amazing-feature main
# Make your changes
git commit -m "feat: add amazing feature"
git push -u origin feature/amazing-feature
```

### 2. Watch cl-test Run Automatically
- Go to GitHub Actions → "Run Tests (cl-test)"
- View the workflow progress
- Fix any failing checks

### 3. Create Pull Request
```bash
gh pr create --title "feat: amazing feature" --body "Description of changes" --base main --head feature-amazing-feature
```

### 4. Merge to Main
- PR reviewer approves the PR
- Merge the PR (1 approver required)
- cl-test and other checks must pass

### 5. Run Production Release (Manual)
```bash
# Go to GitHub Actions → "Production Release with Auto-Tag"
# Click "Run workflow" → Enter tag_name=v1.1.0, release_title="PocketCode v1.1.0", release_notes="Your notes"
# Click "Run workflow" → Watch the pipeline create the release and upload the APK
```

### 5. Tag-Based Auto-Release
```bash
# ⚠️ NOT automatic: a tag push alone does not run release-prod.
# First merge to main (see Release Integrity below), bump the version, then
# dispatch release-prod FROM main with tag_name matching the tag.
gh workflow run release-prod.yml --ref main -f tag_name=v1.1.0 -f release_title="PocketCode v1.1.0"
# → then ALWAYS live-watch the run until it completes (see Live Monitoring)
```

---

## 👀 Live Monitoring — ALWAYS LIVE-WATCH EVERY WORKFLOW

**Mandatory for every agent, every time.** Whenever any workflow is triggered
(`cl-test`, `build-apk`, `release-prod`, PR checks), the agent MUST live-watch
it to completion and report the final result. Never fire-and-forget, and never
claim success before the run finishes.

```bash
gh run list --limit 5                                  # find the run id
gh run watch <run-id>                                  # live-watch until done
gh run view <run-id>                                   # final status + jobs
gh run view <run-id> --log-failed                      # if it failed, read why
```

Rules:
- Use `gh run watch <run-id>` (foreground or background shell). If the watch
  disconnects, immediately re-check with `gh run view <run-id>` — do not assume.
- Report to the user: run URL, conclusion (success/failure), and duration.
- On failure: read `--log-failed`, fix the cause, push, and watch the new run.
  Do not report the task/release as done while a required run is red or pending.
- Same for PRs: `gh pr checks <n> --watch` before merging; merge only when green.
- Subagents may also watch runs, but the owning agent still verifies the final
  `gh run view` result itself.

---

## 🔒 Release Integrity — NEVER RELEASE UNMERGED CODE (v1.2.0 incident)

> 2026-12-24: `v1.2.0` was dispatched from `main` while the fixes lived only on
> `feature/provider-selection`. The APK therefore shipped the old bugs
> (literal `` `<Bot size={14} /> Change` `` text, `400 temperature must be 1`,
> "Speech synthesis is unavailable"). `tag_name` input only **names** the
> release — it does **NOT** select which code is built. The build always uses
> the branch the workflow is dispatched from (`main` by default).

Before ANY production release, ALL of the following are mandatory:

1. **Merge first, release second.** Every fix/feature commit must already be on
   `origin/main` (merged via PR). If unmerged commits exist, STOP: create/merge
   the PR to `main` first. Never tag or dispatch a release to "include" them.
   ```bash
   git fetch origin
   git rev-list --count origin/main..origin/feature/provider-selection
   # MUST print 0 before releasing. If > 0, merge the PR first.
   git branch -a --contains <fix-commit>   # must list main / remotes/origin/main
   ```
2. **Dispatch from `main` explicitly**, with a tag that does not yet exist:
   ```bash
   gh workflow run release-prod.yml --ref main -f tag_name=vX.Y.Z -f release_title="PocketCode vX.Y.Z"
   ```
3. **Verify the run built the right code** (branch + SHA must be `main` HEAD /
   the merge commit), then live-watch it (see above):
   ```bash
   gh api repos/habibbrox2/pocketcode/actions/runs/<run-id> --jq '{branch:.head_branch, sha:.head_sha}'
   ```
4. **Verify the published release**: `gh release view vX.Y.Z` must show the APK
   assets, and the tag must point at a commit contained in `main`
   (`git branch -a --contains <tag-commit>` includes `main`).
5. **Spot-check released code on `origin/main`** for the fixes being shipped,
   e.g.: `git show origin/main:src/lib/provider.ts` contains
   `rejectsTemperature`; `src/lib/device-speech.ts` and
   `DeviceSpeechPlugin.java` exist; no literal `` `<Bot size={14} /> Change` ``
   template string in `chat-view.tsx`.
6. Only then tell the user the release is published — with the release URL,
   run URL, branch/SHA built, and asset list.

---

## 📁 Workflow Files Created

| File | Purpose |
|---|---|
| `.github/workflows/cl-test.yml` | Test suite on feature branches & PRs |
| `.github/workflows/build-apk.yml` | Manual Android debug APK build |
| `.github/workflows/release-prod.yml` | Production release with auto-tagging and APK upload |

---

## 📄 Documentation Files

| File | Updated |
|---|---|
| `agents.md` | ✅ Created with `main` branch strategy and live monitoring |
| `CONTRIBUTING.md` | ✅ Updated to use `main` branch |
| `README.md` | ✅ Updated with runtime app screens system |
| `SECURITY.md` | ✅ Security policy and guidelines |
| `ANDROID_QUICKREF.md` | ✅ Android development reference |
| `.agents/skills/ui-ux-design/SKILL.md` | ✅ UI/UX design system skill (canonical; mirrored at `.claude/skills/ui-ux-design/`) |

---

## 🎯 Quick Start Commands

```bash
# 1. Start a feature on main branch
git checkout -b feature/amazing-feature main

# 2. Make changes and commit
git commit -m "feat: add amazing feature"

# 3. Push to feature branch
git push -u origin feature/amazing-feature

# 4. Create PR via GitHub Web or CLI
gh pr create --title "feat: amazing feature" --body "Description of changes" --base main --head feature/amazing-feature

# 5. Merge PR after checks pass
# 5. Trigger release: git tag v1.1.0 && git push origin v1.1.0
```
