package app.pocketharness.claude.backup

import java.security.GeneralSecurityException
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class BackupCryptoException(message: String) : Exception(message)

object BackupCrypto {

    const val MAX_PAYLOAD_BYTES = 25 * 1024 * 1024
    const val DEFAULT_ITERATIONS = 200_000

    /** Upper bound for the JSON envelope header line, including its trailing newline. */
    const val MAX_HEADER_BYTES = 4 * 1024

    /**
     * Upper bound accepted for PBKDF2 iteration counts in untrusted envelope
     * headers (5x headroom above [DEFAULT_ITERATIONS]). Prevents crafted
     * backups from forcing minutes of CPU work before GCM authentication fails.
     */
    const val MAX_ITERATIONS = 1_000_000

    private const val FORMAT = "pocketcode-backup"
    private const val VERSION = 1
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val KDF_SHA256 = "PBKDF2WithHmacSHA256"
    private const val KDF_SHA1 = "PBKDF2WithHmacSHA1"
    private const val SALT_BYTES = 16
    private const val NONCE_BYTES = 12
    private const val KEY_BITS = 256
    private const val KEY_BYTES = KEY_BITS / 8
    private const val GCM_TAG_BITS = 128

    /**
     * Largest accepted envelope: a capped payload plus the GCM tag, the bounded
     * header, and the header newline. Restore rejects anything larger before
     * parsing or decrypting so an oversized/corrupt file cannot force a huge
     * allocation or decrypt attempt.
     */
    const val MAX_ENVELOPE_BYTES =
        MAX_PAYLOAD_BYTES + GCM_TAG_BITS / 8 + MAX_HEADER_BYTES + 1

    const val TOO_LARGE_MESSAGE = "Backup too large."
    private const val CORRUPT_MESSAGE = "Wrong passphrase or corrupt backup."
    private const val ENCRYPT_FAILED_MESSAGE = "Could not encrypt backup."
    private const val KDF_FAILED_MESSAGE = "Could not derive backup key."

    private val secureRandom = SecureRandom()
    private val HEX_CHARS = "0123456789abcdef".toCharArray()

    data class Header(
        val format: String,
        val version: Int,
        val kdf: String,
        val iterations: Int,
        val salt: ByteArray,
        val cipher: String,
        val nonce: ByteArray,
    ) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Header) return false
            return format == other.format &&
                version == other.version &&
                kdf == other.kdf &&
                iterations == other.iterations &&
                salt.contentEquals(other.salt) &&
                cipher == other.cipher &&
                nonce.contentEquals(other.nonce)
        }

        override fun hashCode(): Int {
            var result = format.hashCode()
            result = 31 * result + version
            result = 31 * result + kdf.hashCode()
            result = 31 * result + iterations
            result = 31 * result + salt.contentHashCode()
            result = 31 * result + cipher.hashCode()
            result = 31 * result + nonce.contentHashCode()
            return result
        }
    }

    fun kdfAlgorithmForSdk(sdkInt: Int): String =
        if (sdkInt >= 26) KDF_SHA256 else KDF_SHA1

    fun toHex(bytes: ByteArray): String {
        val out = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val value = bytes[i].toInt() and 0xFF
            out[i * 2] = HEX_CHARS[value ushr 4]
            out[i * 2 + 1] = HEX_CHARS[value and 0x0F]
        }
        return String(out)
    }

    fun fromHex(hex: String): ByteArray {
        if (hex.length % 2 != 0) {
            throw IllegalArgumentException("Hex string must have even length.")
        }
        val out = ByteArray(hex.length / 2)
        for (i in out.indices) {
            val high = hexDigitValue(hex[i * 2])
            val low = hexDigitValue(hex[i * 2 + 1])
            out[i] = ((high shl 4) or low).toByte()
        }
        return out
    }

    fun deriveKeyBytes(
        passphrase: CharArray,
        salt: ByteArray,
        iterations: Int,
        kdf: String,
    ): ByteArray {
        if (iterations <= 0) {
            throw BackupCryptoException(KDF_FAILED_MESSAGE)
        }
        val spec = PBEKeySpec(passphrase, salt, iterations, KEY_BITS)
        try {
            val factory = SecretKeyFactory.getInstance(kdf)
            return factory.generateSecret(spec).encoded
        } catch (e: GeneralSecurityException) {
            throw BackupCryptoException(KDF_FAILED_MESSAGE)
        } catch (e: IllegalArgumentException) {
            throw BackupCryptoException(KDF_FAILED_MESSAGE)
        } finally {
            spec.clearPassword()
        }
    }

    fun encrypt(
        payload: ByteArray,
        passphrase: CharArray,
        sdkInt: Int,
        iterations: Int = DEFAULT_ITERATIONS,
        maxBytes: Int = MAX_PAYLOAD_BYTES,
    ): ByteArray {
        if (payload.size > maxBytes) {
            throw BackupCryptoException(TOO_LARGE_MESSAGE)
        }
        if (iterations !in 1..MAX_ITERATIONS) {
            throw BackupCryptoException(ENCRYPT_FAILED_MESSAGE)
        }
        val salt = ByteArray(SALT_BYTES).also(secureRandom::nextBytes)
        val kdf = kdfAlgorithmForSdk(sdkInt)
        val key = deriveKeyBytes(passphrase, salt, iterations, kdf)
        try {
            return encryptWithKey(payload, key, kdf, iterations, salt, maxBytes)
        } finally {
            key.fill(0)
        }
    }

    fun decrypt(
        envelope: ByteArray,
        passphrase: CharArray,
    ): ByteArray {
        if (envelope.size > MAX_ENVELOPE_BYTES) {
            throw BackupCryptoException(CORRUPT_MESSAGE)
        }
        try {
            val header = parseHeader(envelope)
            val key = deriveKeyBytes(passphrase, header.salt, header.iterations, header.kdf)
            try {
                return decryptWithKey(envelope, key)
            } finally {
                key.fill(0)
            }
        } catch (e: BackupCryptoException) {
            if (e.message == CORRUPT_MESSAGE) throw e
            throw BackupCryptoException(CORRUPT_MESSAGE)
        } catch (e: Exception) {
            throw BackupCryptoException(CORRUPT_MESSAGE)
        }
    }

    fun encryptWithKey(
        payload: ByteArray,
        key: ByteArray,
        kdf: String,
        iterations: Int,
        salt: ByteArray,
        maxBytes: Int = MAX_PAYLOAD_BYTES,
    ): ByteArray {
        if (payload.size > maxBytes) {
            throw BackupCryptoException(TOO_LARGE_MESSAGE)
        }
        if (key.size != KEY_BYTES) {
            throw BackupCryptoException(ENCRYPT_FAILED_MESSAGE)
        }
        if (kdf != KDF_SHA256 && kdf != KDF_SHA1) {
            throw BackupCryptoException(ENCRYPT_FAILED_MESSAGE)
        }
        if (iterations !in 1..MAX_ITERATIONS) {
            throw BackupCryptoException(ENCRYPT_FAILED_MESSAGE)
        }
        if (salt.size != SALT_BYTES) {
            throw BackupCryptoException(ENCRYPT_FAILED_MESSAGE)
        }
        try {
            val nonce = ByteArray(NONCE_BYTES).also(secureRandom::nextBytes)
            val headerBytes = buildHeader(kdf, iterations, salt, nonce)
                .toByteArray(Charsets.UTF_8)
            val cipher = Cipher.getInstance(CIPHER)
            cipher.init(
                Cipher.ENCRYPT_MODE,
                SecretKeySpec(key, "AES"),
                GCMParameterSpec(GCM_TAG_BITS, nonce),
            )
            val ciphertext = cipher.doFinal(payload)
            val envelope = ByteArray(headerBytes.size + 1 + ciphertext.size)
            System.arraycopy(headerBytes, 0, envelope, 0, headerBytes.size)
            envelope[headerBytes.size] = '\n'.code.toByte()
            System.arraycopy(ciphertext, 0, envelope, headerBytes.size + 1, ciphertext.size)
            return envelope
        } catch (e: BackupCryptoException) {
            throw e
        } catch (e: GeneralSecurityException) {
            throw BackupCryptoException(ENCRYPT_FAILED_MESSAGE)
        } catch (e: IllegalArgumentException) {
            throw BackupCryptoException(ENCRYPT_FAILED_MESSAGE)
        }
    }

    fun decryptWithKey(
        envelope: ByteArray,
        key: ByteArray,
        maxEnvelopeBytes: Int = MAX_ENVELOPE_BYTES,
    ): ByteArray {
        if (envelope.size > maxEnvelopeBytes) {
            throw BackupCryptoException(CORRUPT_MESSAGE)
        }
        try {
            val header = parseHeader(envelope)
            val newlineIndex = findHeaderEnd(envelope)
            val ciphertext = envelope.copyOfRange(newlineIndex + 1, envelope.size)
            if (ciphertext.isEmpty()) {
                throw BackupCryptoException(CORRUPT_MESSAGE)
            }
            if (key.size != KEY_BYTES) {
                throw BackupCryptoException(CORRUPT_MESSAGE)
            }
            val cipher = Cipher.getInstance(CIPHER)
            cipher.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(key, "AES"),
                GCMParameterSpec(GCM_TAG_BITS, header.nonce),
            )
            return cipher.doFinal(ciphertext)
        } catch (e: BackupCryptoException) {
            throw BackupCryptoException(CORRUPT_MESSAGE)
        } catch (e: Exception) {
            throw BackupCryptoException(CORRUPT_MESSAGE)
        }
    }

    fun parseHeader(envelope: ByteArray): Header {
        try {
            val newlineIndex = findHeaderEnd(envelope)
            if (newlineIndex <= 0) {
                throw BackupCryptoException(CORRUPT_MESSAGE)
            }
            val headerLine = String(envelope, 0, newlineIndex, Charsets.UTF_8)
            val json = Json.parseToJsonElement(headerLine).jsonObject

            val format = requireString(json, "format")
            val version = requireInt(json, "version")
            val kdf = requireString(json, "kdf")
            val iterations = requireInt(json, "iterations")
            val salt = fromHex(requireString(json, "salt"))
            val cipher = requireString(json, "cipher")
            val nonce = fromHex(requireString(json, "nonce"))

            if (format != FORMAT) throw BackupCryptoException(CORRUPT_MESSAGE)
            if (version != VERSION) throw BackupCryptoException(CORRUPT_MESSAGE)
            if (cipher != CIPHER) throw BackupCryptoException(CORRUPT_MESSAGE)
            if (kdf != KDF_SHA256 && kdf != KDF_SHA1) {
                throw BackupCryptoException(CORRUPT_MESSAGE)
            }
            if (iterations !in 1..MAX_ITERATIONS) {
                throw BackupCryptoException(CORRUPT_MESSAGE)
            }
            if (salt.size != SALT_BYTES) throw BackupCryptoException(CORRUPT_MESSAGE)
            if (nonce.size != NONCE_BYTES) throw BackupCryptoException(CORRUPT_MESSAGE)

            return Header(
                format = format,
                version = version,
                kdf = kdf,
                iterations = iterations,
                salt = salt,
                cipher = cipher,
                nonce = nonce,
            )
        } catch (e: BackupCryptoException) {
            throw BackupCryptoException(CORRUPT_MESSAGE)
        } catch (e: Exception) {
            throw BackupCryptoException(CORRUPT_MESSAGE)
        }
    }

    private fun findHeaderEnd(envelope: ByteArray): Int {
        val limit = minOf(envelope.size, MAX_HEADER_BYTES)
        for (i in 0 until limit) {
            if (envelope[i] == '\n'.code.toByte()) {
                return i
            }
        }
        throw BackupCryptoException(CORRUPT_MESSAGE)
    }

    private fun buildHeader(
        kdf: String,
        iterations: Int,
        salt: ByteArray,
        nonce: ByteArray,
    ): String {
        val json = buildJsonObject {
            put("format", JsonPrimitive(FORMAT))
            put("version", JsonPrimitive(VERSION))
            put("kdf", JsonPrimitive(kdf))
            put("iterations", JsonPrimitive(iterations))
            put("salt", JsonPrimitive(toHex(salt)))
            put("cipher", JsonPrimitive(CIPHER))
            put("nonce", JsonPrimitive(toHex(nonce)))
        }
        return json.toString()
    }

    private fun requireString(json: JsonObject, key: String): String {
        val primitive = json[key]?.jsonPrimitive ?: throw BackupCryptoException(CORRUPT_MESSAGE)
        if (!primitive.isString) throw BackupCryptoException(CORRUPT_MESSAGE)
        return primitive.content
    }

    private fun requireInt(json: JsonObject, key: String): Int {
        val primitive = json[key]?.jsonPrimitive ?: throw BackupCryptoException(CORRUPT_MESSAGE)
        if (primitive.isString) throw BackupCryptoException(CORRUPT_MESSAGE)
        return primitive.intOrNull ?: throw BackupCryptoException(CORRUPT_MESSAGE)
    }

    private fun hexDigitValue(c: Char): Int = when (c) {
        in '0'..'9' -> c - '0'
        in 'a'..'f' -> c - 'a' + 10
        in 'A'..'F' -> c - 'A' + 10
        else -> throw IllegalArgumentException("Invalid hex character.")
    }
}
