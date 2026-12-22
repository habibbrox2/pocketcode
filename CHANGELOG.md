# 📜 Changelog

All notable changes to PocketCode will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial repository structure
- Next.js 16 with TypeScript and Tailwind CSS
- Capacitor Android target (minSdk 24, targetSdk 36)
- Drizzle ORM with PostgreSQL backend
- Provider management system (Anthropic + OpenAI compatible)
- Session tracking and management
- Project files and virtual filesystem
- Tool execution and approval gates
- Biometric app lock (AndroidX BiometricPrompt)
- Haptics API integration
- Status bar customization
- AI image generation skill integration (101-skills/superpowers)

### Changed
- Migrated from initial monolithic structure to modular architecture
- Updated TypeScript configuration to v5.9.3
- Enhanced .gitignore to exclude build outputs and node_modules
- Improved error handling in API routes
- Updated database schema with token tracking and encrypted keys

### Fixed
- Fixed TypeScript type errors in schema definitions
- Fixed linting issues in component files
- Fixed test configuration for Node.js 20
- Fixed Gradle wrapper distribution URL

## [v1.0.0] - 2026-12-22

### Added
- **Initial release** of PocketCode
- **Capacitor Android app** with native target
- **Next.js 16** workspace with React 19
- **Drizzle ORM** with PostgreSQL database
- **Provider system** (Anthropic Messages, OpenAI Chat Completions)
- **Session management** with model tracking
- **Project files** with version control
- **Tool execution** with approval gates and diffs
- **Messages** with tool call support
- **Tool actions** with input/output tracking
- **App preferences** key-value store
- **Memories** content storage
- **Connectors** catalog and testing
- **AI image generation skill** (101-skills/superpowers@ai-image-generation)
- **GitHub Actions workflow** for production releases
- **Comprehensive .gitignore** excluding node_modules and builds
- **CONTRIBUTING.md** with development guidelines
- **TypeScript type checking** configured
- **ESLint** configuration for code quality
- **Test suite** for domain logic
- **Release pipeline** with quality gates (type, lint, test)
- **v1.0.0 production release** on GitHub

### Changed
- Repository visibility set to private
- Default branch set to `master`
- Description and README documentation added
- Enhanced workflow with quality gates added

## Future Changelog Entrics

Future changes will follow this format. Please reference the GitHub Issues and Pull Requests associated with each change.