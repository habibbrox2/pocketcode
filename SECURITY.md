# 🔒 Security Policy

## Supported Versions

| Version | Supported | Security Updates |
|---|---|---|
| `v1.0.0` | ✅ | Critical fixes only |
| `v1.1.0` | ✅ | Regular security patches |
| `<= v0.9.0` | ❌ | No support |

## Reporting Vulnerabilities

Please report security vulnerabilities via GitHub Issues with the `security` label, or email directly if you prefer private disclosure.

**What to include:**
- Type of vulnerability
- Steps to reproduce
- affected versions
- potential impact
- any mitigations you've found

## Security Guidelines

### Provider Credentials

| Rule | Detail |
|---|---|
| **Never commit plaintext keys** | All API keys must be stored encrypted |
| **Use `apiKeyEncrypted` field** | Database schema stores encrypted keys |
| **Set `PROVIDER_ENCRYPTION_KEY`** | Required in production environment |
| **Development vs Production** | Cleartext only for dev (`server.cleartext: true`) |

### Environment Variables

| Variable | Required | Description | Sensitivity |
|---|---|---|---|
| `DATABASE_URL` | ✅ | PostgreSQL connection string | 🔴 High |
| `PROVIDER_ENCRYPTION_KEY` | ✅ (prod) | Encryption key for API keys | 🔴 High |
| `CAPACITOR_SERVER_URL` | Optional | Android WebView backend URL | 🟡 Medium |
| `PORT` | Optional | Server port (default: 3000) | 🟢 Low |
| `NODE_ENV` | Optional | Set to `production` for release | 🟢 Low |

### Android Security

| Requirement | Detail |
|---|---|
| **HTTPS for release** | Cleartext only allowed in development |
| **No `127.0.0.1`** | On Android, this refers to the phone itself - always use actual IP/hostname |
| **Biometric app lock** | Uses AndroidX BiometricPrompt with device-credential fallback |
| **Camera/Microphone** | Permission requested at runtime; HTTPS required for physical devices |
| **Keystore for release** | Required for signing APK/AAB for store submission |

### Outbound Web Tools

| Rule | Detail |
|---|---|
| **Public HTTP(S) only** | `web_search` and `web_fetch` reject non-HTTP schemes and URLs with embedded credentials |
| **No private networks** | Loopback, link-local (`169.254.0.0/16`), RFC1918, unique-local IPv6, and single-label hosts are refused |
| **Validated redirects** | Redirects are followed manually (max 5) and every hop is re-checked against the private-host rules |

### Dependency Security

- Regularly run `npm audit` to check for vulnerable dependencies
- Keep `package.json` and `package-lock.json` updated
- Monitor for security updates in `@capacitor/*`, `drizzle-orm`, and Next.js packages

### Best Practices

1. **Never hardcode** API keys, secrets, or passwords in source code
2. **Use environment variables** for all configurable values
3. **Rotate keys** regularly, especially after potential exposure
4. **Least privilege** - grant only necessary permissions
5. **HTTPS everywhere** in production; development may use HTTP with cleartext enabled
6. **Review git diff** before committing - ensure no secrets accidentally included
7. **Run `npm audit`** as part of your pre-commit workflow

## Secure Configuration Example

```env
# .env.example (commit this - no secrets)
DATABASE_URL=postgresql://user:password@host:5432/pocketcode
PORT=3000
NODE_ENV=development
CAPACITOR_SERVER_URL=http://10.0.2.2:3000/workspace
PROVIDER_ENCRYPTION_KEY=CHANGE_THIS_TO_A_STRONG_RANDOM_KEY

# Production should set these via GitHub Secrets or environment hosting platform
```

## Security Checklist (Before Any Release)

- [ ] `PROVIDER_ENCRYPTION_KEY` is set and not the default placeholder
- [ ] No plaintext API keys in source code or git history
- [ ] `DATABASE_URL` uses secure connection (postgres:// or similar)
- [ ] Android release configuration uses HTTPS URL, not `127.0.0.1` or `localhost`
- [ ] Camera/microphone permissions are explicitly requested, not assumed
- [ ] Biometric app lock is configured with fallback
- [ ] `npm audit` passes with no critical vulnerabilities
- [ ] All environment variables are sourced from secure storage, not committed to repo