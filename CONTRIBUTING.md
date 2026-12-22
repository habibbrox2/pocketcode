# 🤝 Contributing to PocketCode

Thank you for considering contributing to PocketCode! This guide helps you get started with development, testing, and release processes.

## 🛠️ Development Setup

### Prerequisites

| Requirement | Version/Details |
|---|---|
| Node.js | >=20 |
| npm/pnpm | Latest |
| Git | Latest |
| GitHub CLI | Optional (for repo operations) |

### Local Development

```bash
# 1. Clone the repository
git clone https://github.com/habibbrox2/pocketcode.git
cd pocketcode

# 2. Install dependencies
npm install

# 3. Set up environment variables
# Copy .env.example to .env and fill in values
cp .env.example .env
# Required env vars:
# - DATABASE_URL (PostgreSQL connection string)
# - PORT (server port, default 3000)
# - CAPACITOR_SERVER_URL (optional, for Android development)

# 4. Start development server
npm run dev
# App runs at http://localhost:3000

# 5. Sync Capacitor for Android
npx cap sync android

# 6. Open in Android Studio
#   cd android && ./gradlew assembleDebug
#   Or open android/ in Android Studio and run
```

## 📦 Project Structure

```
pocketcode/
├── android/              # Capacitor Android native project
│   ├── app/              # Android Studio Gradle project
│   └── gradle/           # Build configuration
├── src/                  # Next.js + TypeScript source
│   ├── app/              # API routes and pages
│   ├── components/       # React UI components
│   ├── db/               # Drizzle ORM schema & operations
│   └── lib/              # Utility libraries and services
├── .github/              # GitHub Actions workflows
│   └── workflows/        # CI/CD pipelines
├── public/               # Static assets (icons, manifest, sw.js)
├── package.json          # Dependencies and scripts
├── tsconfig.json         # TypeScript configuration
└── README.md             # Project overview
```

## 🧪 Testing

### Run Tests

```bash
# Run all tests
npm test

# Type check
npm run typecheck

# Lint
npm run lint
```

### Test Coverage

The project includes:
- **Unit tests** for domain logic (approval state machine, mutation resolution)
- **Integration points** with Drizzle ORM
- **Test fixtures** in `tests/` directory

### Adding Tests

```bash
# Create a new test file
# Follow the pattern in tests/approval.test.ts
# Run: npm test to verify
```

## 🛡️ Code Quality

### TypeScript

```bash
npm run typecheck  # tsc --noEmit
```

### Linting

```bash
npm run lint       # eslint .
```

### Format Check

The project uses standard TypeScript/React patterns. No separate formatter configured - use your editor's auto-format.

## 📱 Android Development

### Prerequisites

- Android Studio (latest recommended)
- Android SDK (minSdk 24, targetSdk 36)
- Oracle JDK 17 or OpenJDK 17

### Development Workflow

```bash
# 1. Start the backend
npm run dev

# 2. Sync web assets to Android
npx cap sync android

# 3. Open in Android Studio
cd android
#   ./gradlew assembleDebug   # Build debug APK
#   Or: open the project in Android Studio GUI

# 4. Run on emulator or device
#   - Emulator: Use `http://10.0.2.2:3000/workspace` for host loopback
#   - Physical device: Set CAPACITOR_SERVER_URL to HTTPS URL

# 5. Enable required permissions
#   - Camera, Microphone (for dictation/recording)
#   - Internet (always required)
```

### Configuration

| Setting | File | Description |
|---|---|---|
| `appId` | `capacitor.config.ts` | Android package namespace |
| `backgroundColor` | `capacitor.config.ts` | App background hex color |
| `CAPACITOR_SERVER_URL` | Environment var | Backend URL for Android WebView |
| `minSdkVersion` | `android/variables.gradle` | Minimum Android version |
| `targetSdkVersion` | `android/variables.gradle` | Target Android version |

### Release Configuration

```bash
# Set production server URL
export CAPACITOR_SERVER_URL=https://your-deployment.example/workspace

# Sync and open in Android Studio
npx cap sync android

# Build release APK/AAB
cd android
./gradlew bundleRelease  # App Bundle
./gradlew assembleRelease  # Release APK
```

## 🏷️ Release Process

### Git Tags

Releases are triggered by Git tags matching `v*`:

```bash
# Create a new release tag
git tag v1.1.0

# Push to GitHub (triggers GitHub Actions workflow)
git push origin v1.1.0
```

### GitHub Actions Workflow

The `.github/workflows/release.yml` workflow runs automatically:

1. **Quality Gates**: TypeScript check, Lint, Tests
2. **Build**: Next.js production build, Capacitor sync
3. **Release**: Creates GitHub Release with auto-generated notes
4. **Publish**: Outputs success summary

### Manual Release (via UI)

1. Go to GitHub Actions → "Production Release with Quality Gates"
2. Click "Run workflow"
3. Enter:
   - **Tag name**: `v1.1.0`
   - **Release title**: `PocketCode v1.1.0`
   - **Release notes**: Your release notes
4. Trigger → Watch the pipeline run

### Version Bumping

Follow semantic versioning:

| Version | When to Increment |
|---|---|
| **Patch** `v1.0.1` | Bug fixes, small improvements |
| **Minor** `v1.1.0` | New features, additions |
| **Major** `v2.0.0` | Breaking changes, architecture updates |

## 🔒 Security Guidelines

### Provider Credentials

- **Never** commit plaintext API keys
- Use `apiKeyEncrypted` field in the `providers` table
- Set `PROVIDER_ENCRYPTION_KEY` in production environment
- Never expose `127.0.0.1:11434` as provider URL on Android devices - it refers to the backend host

### Android Permissions

- Camera/Microphone requested only when dictation/video recording is used
- Biometric app lock uses AndroidX BiometricPrompt
- Voice approval unavailable while device is locked
- Media capture most reliable over HTTPS

### Environment Variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | ✅ | PostgreSQL connection string |
| `PORT` | Optional | Server port (default: 3000) |
| `CAPACITOR_SERVER_URL` | Optional | Android WebView backend URL |
| `PROVIDER_ENCRYPTION_KEY` | ✅ (production) | Encryption key for API keys |
| `NODE_ENV` | Optional | Set to `production` for release |

## 🐛 Issue Reporting

When filing issues, please include:

1. **Description**: What problem are you experiencing?
2. **Steps to reproduce**: How can we reproduce the issue?
3. **Expected behavior**: What should happen?
4. **Actual behavior**: What actually happens
5. **Environment**:
   - OS & version
   - Node.js version
   - npm/pnpm version
   - Android version (if applicable)
6. **Screenshots/logs**: If applicable

## 💡 Feature Requests

Feature requests are welcome! Please:

1. Check existing issues first (avoid duplicates)
2. Describe the feature and its benefits
3. Explain the use case
4. Suggest implementation ideas (optional)

## 📬 Communication

- **GitHub Discussions**: Ask questions, share ideas
- **GitHub Issues**: Bug reports, feature requests
- **Pull Requests**: Code contributions follow the workflow below

## 📥 Pull Request Workflow

1. **Fork the repository** (or work in your branch)
2. **Create a feature branch**
   ```bash
   git checkout -b feature/amazing-feature
   ```
3. **Make your changes**
4. **Commit with descriptive messages**
   ```bash
   git commit -m "feat: add amazing feature"
   ```
5. **Push to your branch**
   ```bash
   git push origin feature/amazing-feature
   ```
6. **Open a Pull Request** against `master` branch
7. **Fill the PR template** with:
   - Description of changes
   - Type of change (feat, fix, docs, chore, etc.)
   - Testing performed
   - Screenshots (if UI changes)
8. **Address reviewer feedback**
9. **Merge** once approved

## 🙏 Thank You

Thank you for contributing to PocketCode! Your help makes this project better for everyone.

- ⭐️ **Star the repo** on GitHub
- 🐛 **Report bugs** to help us improve
- 💡 **Suggest features** you'd like to see
- 📝 **Write documentation** to help others
- 🤝 **Contribute code** to add new functionality