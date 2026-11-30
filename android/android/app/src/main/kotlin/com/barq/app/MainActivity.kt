package com.barq.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ContentValues
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException

class MainActivity : FlutterActivity() {
    private val downloadsChannel = "com.barq.app/downloads"
    private val downloadsSaveLock = Any()

    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        createBarqNotificationChannels()
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, downloadsChannel)
            .setMethodCallHandler { call, result ->
                if (call.method != "saveFileToDownloads") {
                    result.notImplemented()
                    return@setMethodCallHandler
                }
                val path = call.argument<String>("path")
                val name = call.argument<String>("name")
                if (path.isNullOrBlank() || name.isNullOrBlank()) {
                    result.error("invalid_arguments", "Missing file path or name", null)
                    return@setMethodCallHandler
                }
                // File copies may be up to 60 MB. Never run them on the
                // Android UI thread, especially on older devices such as Galaxy S7.
                Thread({
                    try {
                        val savedName = synchronized(downloadsSaveLock) {
                            saveFileToPublicDownloads(File(path), name)
                        }
                        runOnUiThread { result.success(savedName) }
                    } catch (error: Exception) {
                        runOnUiThread {
                            result.error("save_failed", error.message ?: "Unable to save download", null)
                        }
                    }
                }, "barq-download-save").apply {
                    isDaemon = true
                    start()
                }
            }
    }

    private fun saveFileToPublicDownloads(source: File, requestedName: String): String {
        if (!source.isFile) throw IOException("Downloaded file is missing")
        val leafName = requestedName.replace('\\', '/').substringAfterLast('/')
        val safeName = leafName.map { character ->
            if (character.code < 32 || character in "<>:\"|?*") '_' else character
        }.joinToString("").trim()
        if (safeName.isBlank() || safeName == "." || safeName == "..") {
            throw IOException("Invalid download name")
        }
        val extension = safeName.substringAfterLast('.', "").lowercase()
        val mimeType = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
            ?: "application/octet-stream"

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = contentResolver
            val uniqueName = nextAvailableDownloadName(safeName)
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, uniqueName)
                put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/BARQ")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IOException("Unable to create Downloads entry")
            try {
                resolver.openOutputStream(uri, "w")?.use { output ->
                    FileInputStream(source).use { input -> input.copyTo(output) }
                } ?: throw IOException("Unable to open Downloads entry")
                val ready = ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }
                if (resolver.update(uri, ready, null, null) <= 0) {
                    throw IOException("Unable to finalize Downloads entry")
                }
                return uniqueName
            } catch (error: Exception) {
                resolver.delete(uri, null, null)
                throw error
            }
        }

        if (checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) !=
            PackageManager.PERMISSION_GRANTED) {
            throw SecurityException("Storage permission is required")
        }
        val folder = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            "BARQ"
        )
        if (!folder.exists() && !folder.mkdirs()) throw IOException("Unable to create Downloads/BARQ")
        var destination = File(folder, safeName)
        if (destination.exists()) {
            val dot = safeName.lastIndexOf('.')
            val stem = if (dot > 0) safeName.substring(0, dot) else safeName
            val suffix = if (dot > 0) safeName.substring(dot) else ""
            var index = 1
            do {
                destination = File(folder, "${stem}_${index++}$suffix")
            } while (destination.exists())
        }
        try {
            FileInputStream(source).use { input ->
                FileOutputStream(destination).use { output -> input.copyTo(output) }
            }
            return destination.name
        } catch (error: Exception) {
            destination.delete()
            throw error
        }
    }

    // MediaStore permits duplicate display names. Pick a free name before
    // inserting so repeated downloads do not silently create ambiguous copies.
    private fun nextAvailableDownloadName(requestedName: String): String {
        val dot = requestedName.lastIndexOf('.')
        val stem = if (dot > 0) requestedName.substring(0, dot) else requestedName
        val extension = if (dot > 0) requestedName.substring(dot) else ""
        var candidate = requestedName
        var suffix = 1
        while (true) {
            val cursor = contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.MediaColumns._ID),
                "${MediaStore.MediaColumns.DISPLAY_NAME} = ?",
                arrayOf(candidate),
                null
            ) ?: throw IOException("Unable to check existing Downloads entries")
            val exists = cursor.use { it.moveToFirst() }
            if (!exists) return candidate
            candidate = "${stem}_${suffix++}${extension}"
        }
    }

    private fun createBarqNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return

        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channels = listOf(
            NotificationChannel(
                "barq_messages",
                "رسائل برق الخاصة",
                NotificationManager.IMPORTANCE_HIGH
            ),
            NotificationChannel(
                "barq_groups",
                "رسائل مجموعات برق",
                NotificationManager.IMPORTANCE_HIGH
            ),
            NotificationChannel(
                "barq_statuses",
                "حالات برق",
                NotificationManager.IMPORTANCE_DEFAULT
            )
        )
        channels.forEach { channel ->
            channel.description = "إشعارات تطبيق برق"
            channel.enableVibration(true)
            manager.createNotificationChannel(channel)
        }
    }
}
