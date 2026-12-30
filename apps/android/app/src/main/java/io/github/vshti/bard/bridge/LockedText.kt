package io.github.vshti.bard.bridge

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Turns bytes into others that say nothing without the key, and back. Throws [GeneralSecurityException]. */
interface Lock {
    fun lock(open: ByteArray): ByteArray
    fun unlock(locked: ByteArray): ByteArray
}

/** With a key that Android made and gives nobody, not even Bard. */
class KeystoreLock(private val name: String) : Lock {
    private fun key(): SecretKey {
        val store = KeyStore.getInstance(STORE).apply { load(null) }
        (store.getKey(name, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).apply { init(spec) }.generateKey()
    }

    /** The first bytes are what Android chose to begin with; it never chooses the same twice. */
    override fun lock(open: ByteArray): ByteArray = try {
        lockNow(open)
    } catch (_: GeneralSecurityException) {
        // Android can't use its key any more. What was locked with it is lost anyway.
        KeyStore.getInstance(STORE).apply { load(null) }.deleteEntry(name)
        lockNow(open)
    }

    private fun lockNow(open: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return cipher.iv + cipher.doFinal(open)
    }

    override fun unlock(locked: ByteArray): ByteArray {
        if (locked.size <= BEGINNING) throw GeneralSecurityException("too short")
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, locked, 0, BEGINNING))
        return cipher.doFinal(locked, BEGINNING, locked.size - BEGINNING)
    }

    private companion object {
        const val STORE = "AndroidKeyStore"
        const val CIPHER = "AES/GCM/NoPadding"
        const val BEGINNING = 12
    }
}

/** One text in a file that nobody can read elsewhere. It uses the disk. */
class LockedText(private val file: File, private val lock: Lock) {
    /** Null: there is none, or Android has lost the key to it, as after some updates. */
    @Synchronized
    fun read(): String? = try {
        if (file.exists()) lock.unlock(file.readBytes()).decodeToString() else null
    } catch (_: GeneralSecurityException) {
        null
    }

    /** Null: forgets it. */
    @Synchronized
    fun write(text: String?) {
        if (text == null) {
            if (file.exists() && !file.delete()) throw IOException("could not delete it")
            return
        }
        val fresh = File(file.path + ".new")
        fresh.writeBytes(lock.lock(text.encodeToByteArray()))
        if (!fresh.renameTo(file)) throw IOException("could not store it")
    }
}
