import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function encryptionKey() {
  // Production must pin credential encryption to its own key material. Falling
  // back to DATABASE_URL there would silently rotate every stored credential
  // whenever the database password changed, so fail loudly instead. Local
  // development keeps the DATABASE_URL fallback for convenience.
  const configured = process.env.PROVIDER_ENCRYPTION_KEY?.trim();
  if (configured) return createHash("sha256").update(configured).digest();
  if (process.env.NODE_ENV === "production") {
    throw new Error("PROVIDER_ENCRYPTION_KEY is required in production before storing provider credentials.");
  }
  const material = process.env.DATABASE_URL;
  if (!material) {
    throw new Error("Set PROVIDER_ENCRYPTION_KEY or DATABASE_URL before storing provider credentials.");
  }
  return createHash("sha256").update(material).digest();
}

export function encryptSecret(value: string) {
  if (!value) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptSecret(value: string | null) {
  if (!value) return "";
  const [version, ivText, tagText, payload] = value.split(".");
  if (version !== "v1" || !ivText || !tagText || !payload) {
    throw new Error("The stored provider credential has an unsupported format.");
  }
  const key = encryptionKey();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(payload, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("The stored credential could not be decrypted. The encryption key may have changed; re-enter the credential.");
  }
}

export function secretHint(value?: string) {
  const clean = value?.trim();
  return clean ? `••••${clean.slice(-4)}` : null;
}
