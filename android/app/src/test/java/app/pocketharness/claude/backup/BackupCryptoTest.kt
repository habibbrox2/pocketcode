package app.pocketharness.claude.backup

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BackupCryptoTest {

    private val passphrase = "correct horse".toCharArray()

    @Test
    fun roundTripWithPassphrasePreservesBytes() {
        val payload = "hello backup\nunicode ✓".toByteArray(Charsets.UTF_8)

        val envelope = BackupCrypto.encrypt(
            payload = payload,
            passphrase = passphrase,
            sdkInt = 33,
            iterations = 1000,
        )
        val decrypted = BackupCrypto.decrypt(envelope, passphrase)

        assertArrayEquals(payload, decrypted)
    }

    @Test
    fun roundTripWithDerivedKey() {
        val payload = "derived-key payload".toByteArray(Charsets.UTF_8)
        val salt = ByteArray(16) { index -> (index + 1).toByte() }
        val kdf = BackupCrypto.kdfAlgorithmForSdk(33)
        val iterations = 1000
        val key = BackupCrypto.deriveKeyBytes(passphrase, salt, iterations, kdf)

        val envelope = BackupCrypto.encryptWithKey(
            payload = payload,
            key = key,
            kdf = kdf,
            iterations = iterations,
            salt = salt,
        )

        assertArrayEquals(payload, BackupCrypto.decryptWithKey(envelope, key))
        assertArrayEquals(payload, BackupCrypto.decrypt(envelope, passphrase))
    }

    @Test
    fun headerRoundTripsMetadata() {
        val payload = "metadata".toByteArray(Charsets.UTF_8)
        val iterations = 1000

        val first = BackupCrypto.encrypt(payload, passphrase, sdkInt = 33, iterations = iterations)
        val second = BackupCrypto.encrypt(payload, passphrase, sdkInt = 33, iterations = iterations)

        val header = BackupCrypto.parseHeader(first)
        assertEquals("pocketcode-backup", header.format)
        assertEquals(1, header.version)
        assertEquals("PBKDF2WithHmacSHA256", header.kdf)
        assertEquals(iterations, header.iterations)
        assertEquals(16, header.salt.size)
        assertEquals("AES/GCM/NoPadding", header.cipher)
        assertEquals(12, header.nonce.size)

        assertFalse(first.contentEquals(second))
        assertFalse(header.salt.contentEquals(BackupCrypto.parseHeader(second).salt))
        assertFalse(header.nonce.contentEquals(BackupCrypto.parseHeader(second).nonce))
    }

    @Test
    fun wrongPassphraseFailsWithoutReturningData() {
        val envelope = BackupCrypto.encrypt(
            "secret".toByteArray(Charsets.UTF_8),
            passphrase,
            sdkInt = 33,
            iterations = 1000,
        )

        val error = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.decrypt(envelope, "wrong horse".toCharArray())
        }

        assertEquals("Wrong passphrase or corrupt backup.", error.message)
    }

    @Test
    fun tamperedCiphertextFails() {
        val envelope = BackupCrypto.encrypt(
            "secret".toByteArray(Charsets.UTF_8),
            passphrase,
            sdkInt = 33,
            iterations = 1000,
        )
        val tampered = envelope.copyOf()
        tampered[tampered.lastIndex] = (tampered[tampered.lastIndex].toInt() xor 0x01).toByte()

        val error = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.decrypt(tampered, passphrase)
        }
        assertEquals("Wrong passphrase or corrupt backup.", error.message)
    }

    @Test
    fun unsupportedVersionFails() {
        val envelope = BackupCrypto.encrypt(
            "secret".toByteArray(Charsets.UTF_8),
            passphrase,
            sdkInt = 33,
            iterations = 1000,
        )
        val newlineIndex = envelope.indexOf('\n'.code.toByte())
        val headerLine = String(envelope, 0, newlineIndex, Charsets.UTF_8)
        val ciphertext = envelope.copyOfRange(newlineIndex + 1, envelope.size)
        val modifiedHeader = headerLine.replace("\"version\":1", "\"version\":99")
        assertFalse(modifiedHeader == headerLine)
        val modifiedEnvelope = modifiedHeader.toByteArray(Charsets.UTF_8) +
            byteArrayOf('\n'.code.toByte()) +
            ciphertext

        val error = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.decrypt(modifiedEnvelope, passphrase)
        }
        assertEquals("Wrong passphrase or corrupt backup.", error.message)
    }

    @Test
    fun payloadOverLimitFails() {
        val error = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.encrypt(
                payload = ByteArray(5) { 1 },
                passphrase = passphrase,
                sdkInt = 33,
                iterations = 1000,
                maxBytes = 4,
            )
        }
        assertEquals("Backup too large.", error.message)
    }

    @Test
    fun kdfSelectionMatchesSdk() {
        assertEquals("PBKDF2WithHmacSHA1", BackupCrypto.kdfAlgorithmForSdk(24))
        assertEquals("PBKDF2WithHmacSHA256", BackupCrypto.kdfAlgorithmForSdk(26))
        assertEquals("PBKDF2WithHmacSHA256", BackupCrypto.kdfAlgorithmForSdk(36))
    }

    @Test
    fun overCapIterationsHeaderFailsFast() {
        val envelope = BackupCrypto.encrypt(
            "secret".toByteArray(Charsets.UTF_8),
            passphrase,
            sdkInt = 33,
            iterations = 1000,
        )
        val newlineIndex = envelope.indexOf('\n'.code.toByte())
        val headerLine = String(envelope, 0, newlineIndex, Charsets.UTF_8)
        val ciphertext = envelope.copyOfRange(newlineIndex + 1, envelope.size)
        val modifiedHeader = headerLine.replace("\"iterations\":1000", "\"iterations\":2147483647")
        assertFalse(modifiedHeader == headerLine)
        val modifiedEnvelope = modifiedHeader.toByteArray(Charsets.UTF_8) +
            byteArrayOf('\n'.code.toByte()) +
            ciphertext

        val startedAtNanos = System.nanoTime()
        val error = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.decrypt(modifiedEnvelope, passphrase)
        }
        val elapsedMillis = (System.nanoTime() - startedAtNanos) / 1_000_000L

        assertEquals("Wrong passphrase or corrupt backup.", error.message)
        assertTrue("Expected fast rejection, took ${elapsedMillis}ms", elapsedMillis < 2000L)
    }

    @Test
    fun encryptWithKeyRejectsInvalidParameters() {
        val payload = "payload".toByteArray(Charsets.UTF_8)
        val validKey = BackupCrypto.deriveKeyBytes(
            passphrase,
            ByteArray(16) { 1 },
            1000,
            "PBKDF2WithHmacSHA256",
        )
        val validSalt = ByteArray(16) { 2 }

        assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.encryptWithKey(
                payload = payload,
                key = validKey,
                kdf = "PBKDF2WithHmacSHA256",
                iterations = 1000,
                salt = ByteArray(15) { 2 },
            )
        }
        assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.encryptWithKey(
                payload = payload,
                key = validKey,
                kdf = "PBKDF2WithHmacSHA256",
                iterations = 0,
                salt = validSalt,
            )
        }
        assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.encryptWithKey(
                payload = payload,
                key = validKey,
                kdf = "PBKDF2WithHmacSHA256",
                iterations = BackupCrypto.MAX_ITERATIONS + 1,
                salt = validSalt,
            )
        }
        assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.encryptWithKey(
                payload = payload,
                key = validKey,
                kdf = "PBKDF2WithHmacMD5",
                iterations = 1000,
                salt = validSalt,
            )
        }
    }

    @Test
    fun oversizedEnvelopeIsRejectedBeforeDecrypting() {
        val payload = "small payload".toByteArray(Charsets.UTF_8)
        val salt = ByteArray(16) { index -> (index + 3).toByte() }
        val kdf = BackupCrypto.kdfAlgorithmForSdk(33)
        val iterations = 1000
        val key = BackupCrypto.deriveKeyBytes(passphrase, salt, iterations, kdf)
        val envelope = BackupCrypto.encryptWithKey(
            payload = payload,
            key = key,
            kdf = kdf,
            iterations = iterations,
            salt = salt,
        )

        // Sanity: the envelope decrypts under the default cap.
        assertArrayEquals(payload, BackupCrypto.decryptWithKey(envelope, key))

        // With a smaller cap the same envelope is rejected before any decrypt attempt.
        val gateError = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.decryptWithKey(
                envelope,
                key,
                maxEnvelopeBytes = envelope.size - 1,
            )
        }
        assertEquals("Wrong passphrase or corrupt backup.", gateError.message)

        // Default cap rejects an over-limit envelope quickly without parsing/decrypting.
        val oversized = ByteArray(BackupCrypto.MAX_ENVELOPE_BYTES + 1)
        val startedAtNanos = System.nanoTime()
        val sizeError = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.decrypt(oversized, passphrase)
        }
        val elapsedMillis = (System.nanoTime() - startedAtNanos) / 1_000_000L
        assertEquals("Wrong passphrase or corrupt backup.", sizeError.message)
        assertTrue("Expected fast rejection, took ${elapsedMillis}ms", elapsedMillis < 2000L)

        val keyError = assertThrows(BackupCryptoException::class.java) {
            BackupCrypto.decryptWithKey(oversized, key)
        }
        assertEquals("Wrong passphrase or corrupt backup.", keyError.message)
    }

    @Test
    fun hexRoundTrip() {
        val bytes = byteArrayOf(0x00, 0x0f, 0x10, 0x7f, 0x80.toByte(), 0xff.toByte())
        assertEquals("000f107f80ff", BackupCrypto.toHex(bytes))
        assertArrayEquals(bytes, BackupCrypto.fromHex(BackupCrypto.toHex(bytes)))
    }
}
