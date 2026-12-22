# 📋 PocketCode GitHub Actions Workflow Flow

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
- Push to `v*` tags (e.g., `v1.0.0`, `v1.1.0`)
- Manual (`workflow_dispatch`) for custom releases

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
gh pr create --title "feat: amazing feature" --body "Description of changes" --base main --head feature/amazing-feature
```

### 4. Merge to Main
- PR reviewer approves the PR
- Merge the PR (1 approver required)
- cl-test and other checks must pass

### 5. Run Production Release (Manual)
```bash
# Go to GitHub Actions → "Production Release with Auto-Tag"
# Click "Run workflow"
# Enter: tag_name=v1.1.0, release_title="PocketCode v1.1.0", release_notes="Your notes"
# Click "Run workflow" → Watch the pipeline create the release and upload the APK
```

### 5. Tag-Based Auto-Release
```bash
git tag v1.1.0
git push origin v1.1.0
# → GitHub Actions auto-runs quality-gates + creates release + uploads APK
```

---

## 👀 Live Monitoring

**Important**: Feature branches are automatically deleted after merging to `main`. 
Always watch the live merge status using subagents to verify successful merges and workflow execution.

- Use `gh pr merge <number>` to merge PRs
- Monitor Actions tab for workflow completion
- Subagents can be used to check branch status and workflow runs in real-time

## 📱 Runtime App Screens System

The Pocket Harness application features a comprehensive native-style screen navigation system with **20 screen types** organized under the `MobileScreen` enum. All project features are accessible through these screens:

### Screen Categories

| Category | Screens |
|---|---|
| **Navigation** | more, projects |
| **Development** | connectors, connectorBrowse, capabilities |
| **AI & Tools** | voice, personalize, memory |
| **Privacy & Security** | privacy, sharing, licenses |
| **Information** | about |

### Detailed Screen List

| Screen | Purpose |
|---|---|
| `more` | Searchable menu containing all other screens |
| `projects` | Create, pin, search, and open workspaces |
| `connectors` | Discover and operate custom MCP services |
| `connectorBrowse` | Browse available connectors |
| `capabilities` | Web tools, file editing, network egress, tool access |
| `voice` | Voice mode, dictation, language, approvals |
| `app` | Startup settings, haptics, full screen, app lock |
| `personalize` | Global instructions, memory management, context |
| `memory` | Visitable and editable memories, generation |
| `privacy` | Data privacy, region metadata, session management |
| `sharing` | Export/share session transcripts and JSON |
| `licenses` | Open-source software attributions |
| `about` | Version, execution limitations, build instructions |

### Screen Navigation Flow

```mermaid
flowchart TD
    A[App Screen] --> B[More Screen]
    B --> C[Personalize Screen]
    B --> D[Privacy Screen]
    B --> E[Sharing Screen]
    B --> F[About Screen]
    B --> G[Capabilities Screen]
    B --> H[Voice Screen]
    B --> I[App Screen] --> I1[Startup Settings]
    B --> I2[Security Settings]
    B --> I3[Native Integration]
```

### Usage in Code

Screens are navigated using the `onNavigate` function:

```tsx
// Example navigation
onNavigate("capabilities")
onNavigate("privacy")
onNavigate("app")
```

The `MobileScreen` type ensures type-safe navigation across the application.

---

## 👀 Live Monitoring

**Important**: Feature branches are automatically deleted after merging to `main`. 
Always watch the live merge status using subagents to verify successful merges and workflow execution.

- Use `gh pr merge <number>` to merge PRs
- Monitor Actions tab for workflow completion
- Subagents can be used to check branch status and workflow runs in real-time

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