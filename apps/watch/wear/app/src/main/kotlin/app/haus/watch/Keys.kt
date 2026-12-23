/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import app.haus.wrist.WristJson
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val STORE = "AndroidKeyStore"
private const val NAME = "haus.hub"
private const val IV_BYTES = 12
private const val TAG_BITS = 128

/** The session of this watch, sealed with a key that never leaves its keystore. */
class Keys(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "hub"))

  private fun key(): SecretKey {
    val store = KeyStore.getInstance(STORE).apply { load(null) }
    (store.getKey(NAME, null) as? SecretKey)?.let { return it }
    val spec = KeyGenParameterSpec
      .Builder(NAME, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
      init(spec)
      generateKey()
    }
  }

  private fun cipher() = Cipher.getInstance("AES/GCM/NoPadding")

  /** Nothing where there is none, or where the key is gone after the watch was reset. */
  fun read(): HubSession? = runCatching {
    val sealed = file.readFully()
    val open = cipher().apply {
      init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES))
    }
    val text = open.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES).decodeToString()
    WristJson.decodeFromString(HubSession.serializer(), text)
  }.getOrNull()

  fun write(session: HubSession) {
    val seal = cipher().apply { init(Cipher.ENCRYPT_MODE, key()) }
    val text = WristJson.encodeToString(HubSession.serializer(), session)
    val sealed = seal.iv + seal.doFinal(text.toByteArray())
    val stream = file.startWrite()
    try {
      stream.write(sealed)
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }

  fun clear() = file.delete()
}
