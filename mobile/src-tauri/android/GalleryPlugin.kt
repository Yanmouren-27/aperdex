package cc.yanmouren.aperdex.mobile

import android.Manifest
import android.app.Activity
import android.content.ContentResolver
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.MediaStore.Images.Media
import android.provider.Settings
import android.util.Size
import android.view.View
import android.webkit.WebView
import androidx.annotation.Keep
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Only identifiers and metadata go through JSON. Image data stays in the app process. */
@Keep
@TauriPlugin
class GalleryPlugin(activity: Activity) : Plugin(activity) {
    private val context = activity.applicationContext
    private val resolver = context.contentResolver
    private val prefs = context.getSharedPreferences("gallery", Activity.MODE_PRIVATE)
    private val workers = Executors.newFixedThreadPool(2)
    private val requesting = AtomicBoolean(false)

    init {
        // Preload ONNX Runtime from the APK's native libraries before Rust's setup() opens models.
        try {
            val ortFile = java.io.File(context.applicationInfo.nativeLibraryDir, "libonnxruntime.so")
            if (ortFile.isFile) {
                android.system.Os.setenv("ORT_DYLIB_PATH", ortFile.absolutePath, true)
            }
            System.loadLibrary("onnxruntime")
        } catch (_: Throwable) {
        }
    }

    override fun load(webView: WebView) {
        // Android 15 draws under the system bars. Older WebViews report CSS safe areas as zero.
        webView.post {
            val version = WebView.getCurrentWebViewPackage()?.versionName?.substringBefore('.')?.toIntOrNull()
            // Old Android 10 WebViews can fail to rasterize text with hardware acceleration.
            if (version != null && version < 80) webView.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
            val content = webView.rootView.findViewById<View>(android.R.id.content) ?: return@post
            content.setBackgroundColor(android.graphics.Color.WHITE)
            ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
                val type = WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
                val safe = insets.getInsets(type)
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                WindowInsetsCompat.CONSUMED
            }
            ViewCompat.requestApplyInsets(content)
        }
    }

    private val readPermission: String
        get() = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_IMAGES
                else Manifest.permission.READ_EXTERNAL_STORAGE

    private fun granted(permission: String) =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun access(): String = when {
        granted(readPermission) -> "authorized"
        Build.VERSION.SDK_INT >= 34 && granted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) -> "limited"
        !prefs.getBoolean("asked", false) -> "not_determined"
        else -> "denied"
    }

    @Command
    fun galleryAccess(invoke: Invoke) = invoke.resolveObject(access())

    @Command
    fun requestGalleryPermissionIfNeeded(invoke: Invoke) {
        val host = PluginManager.activity as? MainActivity
            ?: return invoke.reject("请回到应用后重试")
        if (!requesting.compareAndSet(false, true)) return invoke.reject("正在请求相册权限")
        host.runOnUiThread {
            try {
                if (access() == "authorized") {
                    requesting.set(false)
                    invoke.resolveObject(access())
                    return@runOnUiThread
                }
                val permissions = if (Build.VERSION.SDK_INT >= 34)
                    arrayOf(readPermission, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
                else arrayOf(readPermission)
                prefs.edit().putBoolean("asked", true).apply()
                host.requestPermissions(permissions) {
                    requesting.set(false)
                    invoke.resolveObject(access())
                }
            } catch (e: Exception) {
                requesting.set(false)
                invoke.reject(e.message ?: "无法请求照片权限")
            }
        }
    }

    @Command
    fun openGallerySettings(invoke: Invoke) {
        val host = PluginManager.activity ?: return invoke.reject("请回到应用后重试")
        host.runOnUiThread {
            try {
                host.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", context.packageName, null)))
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("请在系统设置中打开 Aperdex 的照片权限")
            }
        }
    }

    private fun background(invoke: Invoke, job: () -> Unit) {
        workers.execute {
            try {
                check(access() in listOf("authorized", "limited")) { "尚未获得照片访问权限" }
                job()
            } catch (e: SecurityException) {
                invoke.reject("照片访问权限已变更，请重新选择照片")
            } catch (e: Exception) {
                invoke.reject(e.message ?: "读取系统相册失败")
            }
        }
    }

    private fun key(volume: String, id: Long) = volume + ":" + id

    private fun uri(key: String): Uri {
        val volume = key.substringBefore(':')
        val id = key.substringAfter(':').toLong()
        require(id >= 0 && volume.matches(Regex("[a-zA-Z0-9_-]+")))
        return ContentUris.withAppendedId(Media.getContentUri(volume), id)
    }

    // Re-check selected IDs on resume even when Android still reports "limited".
    @Command
    fun visibleKeys(invoke: Invoke) = background(invoke) {
        val keys = mutableListOf<String>()
        resolver.query(Media.EXTERNAL_CONTENT_URI, arrayOf(Media.VOLUME_NAME, Media._ID),
            NEVER_PENDING, null, null)?.use { rows ->
            while (rows.moveToNext()) keys.add(key(rows.getString(0), rows.getLong(1)))
        } ?: error("相册暂时不可用")
        check(access() == "limited") { "权限已更改，请重试" }
        invoke.resolveObject(keys)
    }

    @Command
    fun listAssets(invoke: Invoke) = background(invoke) {
        val args = invoke.getArgs()
        val limit = args.getInt("limit").coerceIn(1, 200)
        val after = args.optString("cursor", "")
        val projection = mutableListOf(Media._ID, Media.VOLUME_NAME, Media.DISPLAY_NAME,
            Media.BUCKET_DISPLAY_NAME, Media.SIZE, Media.DATE_MODIFIED, Media.DATE_TAKEN,
            Media.WIDTH, Media.HEIGHT, Media.ORIENTATION)
        if (Build.VERSION.SDK_INT >= 30) projection.add(Media.GENERATION_MODIFIED)
        val query = Bundle().apply {
            var selection = NEVER_PENDING
            if (after.isNotEmpty()) {
                val id = after.substringAfter(':').toLong().toString()
                selection += " AND (_id < ? OR (_id = ? AND volume_name < ?))"
                putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS,
                    arrayOf(id, id, after.substringBefore(':')))
            }
            putString(ContentResolver.QUERY_ARG_SQL_SELECTION, selection)
            putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER, "_id DESC, volume_name DESC")
            putInt(ContentResolver.QUERY_ARG_LIMIT, limit + 1)
        }
        val dates = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT)
        val assets = mutableListOf<Map<String, Any?>>()
        var next: String? = null
        resolver.query(Media.EXTERNAL_CONTENT_URI, projection.toTypedArray(), query, null)?.use { rows ->
            while (rows.moveToNext()) {
                if (assets.size == limit) {
                    next = assets.last()["asset_key"] as String
                    break
                }
                val id = rows.getLong(0)
                val volume = rows.getString(1)
                val name = rows.getString(2) ?: "IMG_" + id
                val album = rows.getString(3) ?: ""
                val size = rows.getLong(4)
                val modified = rows.getLong(5)
                val taken = rows.getLong(6).takeIf { it > 0 } ?: (modified * 1000L)
                val rotated = rows.getInt(9) % 180 != 0
                val generation = if (Build.VERSION.SDK_INT >= 30) rows.getLong(10) else 0L
                assets.add(mapOf(
                    "asset_key" to key(volume, id),
                    "display_name" to name, "album_name" to album,
                    "ext" to name.substringAfterLast('.', "").lowercase(Locale.ROOT),
                    "modified_at_ns" to modified * 1_000_000_000L,
                    "content_revision" to listOf(generation, modified, size, taken, album, name).joinToString(":"),
                    "size_bytes" to size,
                    "width" to rows.getInt(if (rotated) 8 else 7).coerceAtLeast(0),
                    "height" to rows.getInt(if (rotated) 7 else 8).coerceAtLeast(0),
                    "captured_at" to if (taken > 0L) dates.format(Date(taken)) else null
                ))
            }
        } ?: error("相册暂时不可用")
        invoke.resolveObject(mapOf("assets" to assets, "next_cursor" to next))
    }

    @Command
    fun openImage(invoke: Invoke) = background(invoke) {
        val args = invoke.getArgs()
        val uri = uri(args.getString("key"))
        val edge = args.getInt("edge").coerceIn(0, 4096)
        val mime = resolver.getType(uri)
        if (edge == 0 && mime in setOf("image/jpeg", "image/png", "image/webp", "image/gif")) {
            val file = resolver.openFileDescriptor(uri, "r") ?: error("无法打开原图")
            invoke.resolveObject(mapOf("fd" to file.detachFd(), "mime" to mime))
            return@background
        }
        // Android handles EXIF rotation and HEIF here. Keep analysis off the UI thread.
        val bitmap = if (edge in 1..400) {
            resolver.loadThumbnail(uri, Size(edge, edge), null)
        } else {
            val maxEdge = if (edge == 0) 4096 else edge
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
                val w = info.size.width
                val h = info.size.height
                val max = maxOf(w, h)
                if (max > maxEdge) {
                    decoder.setTargetSize(maxOf(1, w * maxEdge / max), maxOf(1, h * maxEdge / max))
                }
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        }
        try {
            val pipe = ParcelFileDescriptor.createPipe()
            ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { out ->
                // Transfer ownership of the read end to Rust before writing to a bounded pipe.
                invoke.resolveObject(mapOf("fd" to pipe[0].detachFd(), "mime" to "image/jpeg"))
                try {
                    bitmap.compress(Bitmap.CompressFormat.JPEG, if (edge == 0) 95 else 89, out)
                } catch (_: java.io.IOException) {
                    // The viewer may close its end while navigating to another image.
                }
            }
        } finally {
            bitmap.recycle()
        }
    }

    companion object {
        private val NEVER_PENDING = if (Build.VERSION.SDK_INT >= 30)
            "is_pending = 0 AND is_trashed = 0" else "is_pending = 0"
    }
}
