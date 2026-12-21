package cc.yanmouren.aperdex.mobile

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ContentResolver
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.provider.MediaStore.Images.Media
import android.provider.Settings
import android.system.Os
import android.util.Log
import android.util.Size
import android.view.View
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.annotation.Keep
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import java.io.File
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
    private val workers = Executors.newFixedThreadPool(4)
    private val requesting = AtomicBoolean(false)
    private val trashing = AtomicBoolean(false)
    @Volatile
    private var pendingTrashKeys: List<String> = emptyList()

    override fun onDestroy(activity: AppCompatActivity) {
        pendingTrashKeys = emptyList()
        trashing.set(false)
    }

    init {
        initOnnxAndQnnRuntime()
    }

    private fun initOnnxAndQnnRuntime() {
        // Configure ONNX Runtime and Qualcomm QNN HTP environment before Rust's setup() opens models.
        try {
            val nativeDir = context.applicationInfo.nativeLibraryDir.orEmpty()
            val ortFile = File(nativeDir, "libonnxruntime.so")
            val qnnEpFile = File(nativeDir, "libonnxruntime_providers_qnn.so")
            val qnnHtpFile = File(nativeDir, "libQnnHtp.so")

            if (ortFile.isFile) {
                Os.setenv("ORT_DYLIB_PATH", ortFile.absolutePath, true)
            }
            if (qnnEpFile.isFile) {
                Os.setenv("ORT_QNN_EP_PATH", qnnEpFile.absolutePath, true)
            }
            if (qnnHtpFile.isFile) {
                Os.setenv("ORT_QNN_BACKEND_PATH", qnnHtpFile.absolutePath, true)
            }

            if (nativeDir.isNotEmpty()) {
                val adspPath = "$nativeDir;/vendor/dsp/cdsp;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp;/dsp"
                Os.setenv("ADSP_LIBRARY_PATH", adspPath, true)

                val existingLd = Os.getenv("LD_LIBRARY_PATH").orEmpty()
                val ldEntries = existingLd.split(':').filter { it.isNotEmpty() }
                if (nativeDir !in ldEntries) {
                    val updatedLd = if (existingLd.isEmpty()) nativeDir else "$existingLd:$nativeDir"
                    Os.setenv("LD_LIBRARY_PATH", updatedLd, true)
                }
            }

            val rawSocVendor: String? = if (Build.VERSION.SDK_INT >= 31) Build.SOC_MANUFACTURER else null
            val rawSocModel: String? = if (Build.VERSION.SDK_INT >= 31) Build.SOC_MODEL else null
            val hardware = Build.HARDWARE.orEmpty()
            val board = Build.BOARD.orEmpty()
            val socVendor = rawSocVendor
                ?.takeIf { it.isNotBlank() && !it.equals(Build.UNKNOWN, ignoreCase = true) }
                ?: hardware
            val socModel = rawSocModel
                ?.takeIf { it.isNotBlank() && !it.equals(Build.UNKNOWN, ignoreCase = true) }
                ?: board
            val fingerprint = Build.FINGERPRINT.orEmpty()

            Os.setenv("APERDEX_SOC_VENDOR", socVendor, true)
            Os.setenv("APERDEX_SOC_MODEL", socModel, true)
            Os.setenv("APERDEX_BUILD_FINGERPRINT", fingerprint, true)

            val probeTokens = listOf(socVendor, socModel, hardware, board)
                .joinToString(" ")
                .lowercase(Locale.ROOT)
                .split(Regex("[^a-z0-9]+"))
                .filter { it.isNotEmpty() }
            val isQualcomm = probeTokens.any { token ->
                token.contains("qualcomm") ||
                    token.contains("snapdragon") ||
                    token in QUALCOMM_EXACT_MARKERS ||
                    QUALCOMM_PREFIX_MARKERS.any { token.startsWith(it) }
            }
            val hasFastRpc = File("/vendor/lib64/libcdsprpc.so").exists() ||
                File("/vendor/lib64/libadsprpc.so").exists()
            val qnnAvailable = isQualcomm && qnnEpFile.isFile && qnnHtpFile.isFile && hasFastRpc
            Os.setenv("APERDEX_QNN_AVAILABLE", if (qnnAvailable) "1" else "0", true)

            Log.i(
                TAG_NPU,
                "Runtime init: vendor=$socVendor model=$socModel hw=$hardware board=$board " +
                    "ort=${ortFile.isFile} qnnEp=${qnnEpFile.isFile} qnnHtp=${qnnHtpFile.isFile} " +
                    "fastRpc=$hasFastRpc isQualcomm=$isQualcomm qnnAvailable=$qnnAvailable"
            )
        } catch (t: Throwable) {
            Log.w(TAG_NPU, "Failed to initialize ORT/QNN environment: ${t.message}", t)
        }

        try {
            System.loadLibrary("onnxruntime")
            Log.i(TAG_NPU, "Preloaded libonnxruntime.so")
        } catch (t: Throwable) {
            Log.w(TAG_NPU, "Failed to preload libonnxruntime.so: ${t.message}", t)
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
        if (host.isFinishing || host.isDestroyed) {
            return invoke.reject("请回到应用后重试")
        }
        if (!requesting.compareAndSet(false, true)) return invoke.reject("正在请求相册权限")
        try {
            host.runOnUiThread {
                val settled = AtomicBoolean(false)
                var destroyObserver: LifecycleEventObserver? = null
                fun finish(error: String? = null) {
                    if (!settled.compareAndSet(false, true)) return
                    destroyObserver?.let { obs ->
                        try {
                            host.lifecycle.removeObserver(obs)
                        } catch (_: Throwable) {
                        }
                    }
                    requesting.set(false)
                    if (error != null) invoke.reject(error) else invoke.resolveObject(access())
                }
                try {
                    if (host.isFinishing || host.isDestroyed) {
                        finish("请回到应用后重试")
                        return@runOnUiThread
                    }
                    if (access() == "authorized") {
                        finish()
                        return@runOnUiThread
                    }
                    val observer = LifecycleEventObserver { _, event ->
                        if (event == Lifecycle.Event.ON_DESTROY) {
                            finish("请回到应用后重试")
                        }
                    }
                    destroyObserver = observer
                    host.lifecycle.addObserver(observer)

                    val permissions = if (Build.VERSION.SDK_INT >= 34)
                        arrayOf(readPermission, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
                    else arrayOf(readPermission)
                    prefs.edit().putBoolean("asked", true).apply()
                    host.requestPermissions(permissions) {
                        finish()
                    }
                } catch (t: Throwable) {
                    finish(t.message ?: "无法请求照片权限")
                }
            }
        } catch (t: Throwable) {
            requesting.set(false)
            invoke.reject(t.message ?: "无法请求照片权限")
        }
    }

    @Command
    fun openGallerySettings(invoke: Invoke) {
        val host = PluginManager.activity ?: return invoke.reject("请回到应用后重试")
        if (host.isFinishing || host.isDestroyed) return invoke.reject("请回到应用后重试")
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
            SUPPORTED_MEDIA, null, null)?.use { rows ->
            while (rows.moveToNext()) {
                val volume = rows.getString(0) ?: DEFAULT_VOLUME
                keys.add(key(volume, rows.getLong(1)))
            }
        } ?: error("相册暂时不可用")
        check(access() == "limited") { "权限已更改，请重试" }
        invoke.resolveObject(keys)
    }

    @Command
    fun listAssets(invoke: Invoke) = background(invoke) {
        val args = invoke.getArgs()
        val limit = args.getInt("limit").coerceIn(1, 200)
        val after = args.optString("cursor", "")
        val totalCount: Int? = if (after.isEmpty()) {
            resolver.query(
                Media.EXTERNAL_CONTENT_URI,
                arrayOf(Media._ID),
                SUPPORTED_MEDIA,
                null,
                null
            )?.use { it.count }
        } else {
            null
        }
        val projection = mutableListOf(Media._ID, Media.VOLUME_NAME, Media.DISPLAY_NAME,
            Media.BUCKET_DISPLAY_NAME, Media.SIZE, Media.DATE_MODIFIED, Media.DATE_TAKEN,
            Media.WIDTH, Media.HEIGHT, Media.ORIENTATION)
        if (Build.VERSION.SDK_INT >= 30) projection.add(Media.GENERATION_MODIFIED)
        val query = Bundle().apply {
            var selection = SUPPORTED_MEDIA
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
                val volume = rows.getString(1) ?: DEFAULT_VOLUME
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
        invoke.resolveObject(mapOf("assets" to assets, "next_cursor" to next, "total_count" to totalCount))
    }

    private fun combineMakeModel(make: String?, model: String?): String {
        val mk = make?.trim().orEmpty()
        val md = model?.trim().orEmpty()
        return when {
            mk.isNotEmpty() && md.isNotEmpty() ->
                if (md.lowercase(Locale.ROOT).startsWith(mk.lowercase(Locale.ROOT))) md else "$mk $md"
            md.isNotEmpty() -> md
            mk.isNotEmpty() -> mk
            else -> ""
        }
    }

    private fun normalizeExifDateTime(raw: String?): String {
        val s = raw?.trim().orEmpty()
        if (s.length >= 10 && s[4] == ':' && s[7] == ':') {
            return s.substring(0, 4) + "-" + s.substring(5, 7) + "-" + s.substring(8)
        }
        return s
    }

    private fun parseExifRational(raw: String?): Double? {
        val s = raw?.trim().orEmpty()
        if (s.isEmpty()) return null
        val slash = s.indexOf('/')
        if (slash > 0) {
            val num = s.substring(0, slash).toDoubleOrNull() ?: return null
            val den = s.substring(slash + 1).toDoubleOrNull() ?: return null
            return if (den != 0.0) num / den else null
        }
        return s.toDoubleOrNull()
    }

    @Command
    fun readExif(invoke: Invoke) = background(invoke) {
        val args = invoke.getArgs()
        val targetUri = uri(args.getString("key"))
        var camera = ""
        var lens = ""
        var exposure = ""
        var takenAt = ""
        var lat: Double? = null
        var lon: Double? = null
        try {
            resolver.openFileDescriptor(targetUri, "r")?.use { pfd ->
                val exif = ExifInterface(pfd.fileDescriptor)
                camera = combineMakeModel(
                    exif.getAttribute(ExifInterface.TAG_MAKE),
                    exif.getAttribute(ExifInterface.TAG_MODEL)
                )
                lens = combineMakeModel(
                    exif.getAttribute("LensMake"),
                    exif.getAttribute("LensModel")
                )
                takenAt = normalizeExifDateTime(
                    exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)
                        ?: exif.getAttribute(ExifInterface.TAG_DATETIME)
                )
                val latLong = FloatArray(2)
                @Suppress("DEPRECATION")
                if (exif.getLatLong(latLong)) {
                    lat = latLong[0].toDouble()
                    lon = latLong[1].toDouble()
                }
                val parts = mutableListOf<String>()
                val fl35 = exif.getAttributeInt(ExifInterface.TAG_FOCAL_LENGTH_IN_35MM_FILM, 0)
                val fl = if (fl35 > 0) fl35.toDouble() else parseExifRational(exif.getAttribute(ExifInterface.TAG_FOCAL_LENGTH))
                if (fl != null && fl > 0.0) {
                    parts.add("${kotlin.math.round(fl).toInt()}mm")
                }
                val fnum = parseExifRational(exif.getAttribute(ExifInterface.TAG_F_NUMBER))
                if (fnum != null && fnum > 0.0) {
                    val s = String.format(Locale.ROOT, "%.1f", fnum).removeSuffix(".0")
                    parts.add("f/$s")
                }
                val exp = parseExifRational(exif.getAttribute(ExifInterface.TAG_EXPOSURE_TIME))
                if (exp != null && exp > 0.0) {
                    if (exp < 1.0) {
                        val denom = kotlin.math.round(1.0 / exp).toInt().coerceAtLeast(1)
                        parts.add("1/${denom}s")
                    } else {
                        val s = String.format(Locale.ROOT, "%.1f", exp).removeSuffix(".0")
                        parts.add("${s}s")
                    }
                }
                @Suppress("DEPRECATION")
                val isoStr = exif.getAttribute(ExifInterface.TAG_ISO_SPEED_RATINGS)
                    ?: exif.getAttribute("PhotographicSensitivity")
                val iso = isoStr?.trim()?.substringBefore(',')?.trim()?.toIntOrNull()
                if (iso != null && iso > 0) {
                    parts.add("ISO $iso")
                }
                exposure = parts.joinToString(" · ")
            }
        } catch (_: Throwable) {
            // Non-EXIF images (PNG/WebP/etc.) safely return empty metadata.
        }
        invoke.resolveObject(mapOf(
            "camera" to camera,
            "lens" to lens,
            "exposure" to exposure,
            "taken_at" to takenAt,
            "lat" to lat,
            "lon" to lon
        ))
    }

    @Command
    fun shareAssets(invoke: Invoke) = background(invoke) {
        val args = invoke.getArgs()
        val arr = args.optJSONArray("keys")
        val keys = mutableListOf<String>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val item = arr.optString(i, "")
                if (item.isNotEmpty()) keys.add(item)
            }
        }
        if (keys.isEmpty()) {
            invoke.reject("没有可分享的照片")
            return@background
        }
        val title = args.optString("title", "分享照片")
        val uris = ArrayList<Uri>(keys.size)
        for (k in keys) {
            uris.add(uri(k))
        }
        val host = PluginManager.activity ?: return@background invoke.reject("请回到应用后重试")
        if (host.isFinishing || host.isDestroyed) {
            invoke.reject("请回到应用后重试")
            return@background
        }
        val intent = if (uris.size == 1) {
            val mime = resolver.getType(uris[0]) ?: "image/*"
            Intent(Intent.ACTION_SEND).apply {
                type = mime
                putExtra(Intent.EXTRA_STREAM, uris[0])
                clipData = ClipData.newRawUri("photo", uris[0])
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        } else {
            Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                type = "image/*"
                putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                val clip = ClipData.newRawUri("photos", uris[0])
                for (i in 1 until uris.size) {
                    clip.addItem(ClipData.Item(uris[i]))
                }
                clipData = clip
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }
        val chooser = Intent.createChooser(intent, title).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        host.runOnUiThread {
            try {
                host.startActivity(chooser)
                invoke.resolveObject(mapOf("shared" to uris.size))
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "无法打开系统分享")
            }
        }
    }

    @Command
    fun trashAssets(invoke: Invoke) = background(invoke) {
        val args = invoke.getArgs()
        val arr = args.optJSONArray("keys")
        val keys = mutableListOf<String>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val item = arr.optString(i, "")
                if (item.isNotEmpty()) keys.add(item)
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            invoke.resolveObject(
                mapOf(
                    "supported" to false,
                    "trashed" to false,
                    "canceled" to false,
                    "mode" to "index_only",
                    "keys" to emptyList<String>()
                )
            )
            return@background
        }
        if (keys.isEmpty()) {
            invoke.resolveObject(
                mapOf(
                    "supported" to true,
                    "trashed" to false,
                    "canceled" to false,
                    "mode" to "system_trash",
                    "keys" to emptyList<String>()
                )
            )
            return@background
        }
        val existingUris = mutableListOf<Uri>()
        for (k in keys) {
            val u = uri(k)
            val exists = try {
                resolver.query(u, arrayOf(Media._ID), null, null, null)?.use { it.moveToFirst() } == true
            } catch (_: Throwable) {
                false
            }
            if (exists) existingUris.add(u)
        }
        if (existingUris.isEmpty()) {
            invoke.resolveObject(
                mapOf(
                    "supported" to true,
                    "trashed" to true,
                    "canceled" to false,
                    "mode" to "system_trash",
                    "keys" to keys
                )
            )
            return@background
        }
        val host = PluginManager.activity ?: return@background invoke.reject("请回到应用后重试")
        if (host.isFinishing || host.isDestroyed) {
            invoke.reject("请回到应用后重试")
            return@background
        }
        if (!trashing.compareAndSet(false, true)) {
            invoke.reject("正在处理系统回收站请求，请稍候")
            return@background
        }
        pendingTrashKeys = keys
        try {
            val pi = MediaStore.createTrashRequest(resolver, existingUris, true)
            val req = IntentSenderRequest.Builder(pi.intentSender).build()
            host.runOnUiThread {
                try {
                    startIntentSenderForResult(invoke, req, "onTrashAssetsResult")
                } catch (t: Throwable) {
                    pendingTrashKeys = emptyList()
                    trashing.set(false)
                    invoke.reject(t.message ?: "无法调用系统回收站")
                }
            }
        } catch (t: Throwable) {
            pendingTrashKeys = emptyList()
            trashing.set(false)
            invoke.reject(t.message ?: "无法创建系统回收站请求")
        }
    }

    @ActivityCallback
    fun onTrashAssetsResult(invoke: Invoke, result: ActivityResult) {
        val keys = pendingTrashKeys
        pendingTrashKeys = emptyList()
        trashing.set(false)
        if (result.resultCode == Activity.RESULT_OK) {
            invoke.resolveObject(
                mapOf(
                    "supported" to true,
                    "trashed" to true,
                    "canceled" to false,
                    "mode" to "system_trash",
                    "keys" to keys
                )
            )
        } else {
            invoke.resolveObject(
                mapOf(
                    "supported" to true,
                    "trashed" to false,
                    "canceled" to true,
                    "mode" to "system_trash",
                    "keys" to emptyList<String>()
                )
            )
        }
    }

    private fun decodeSoftwareBitmap(uri: Uri, maxEdge: Int): Bitmap =
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
            val w = info.size.width
            val h = info.size.height
            val max = maxOf(w, h)
            if (max > maxEdge) {
                decoder.setTargetSize(maxOf(1, w * maxEdge / max), maxOf(1, h * maxEdge / max))
            }
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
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
        val maxEdge = if (edge == 0) 4096 else edge
        val rawBitmap = if (edge in 1..400) {
            try {
                resolver.loadThumbnail(uri, Size(edge, edge), null)
            } catch (e: Exception) {
                Log.w(TAG_NPU, "loadThumbnail failed for $uri, falling back to ImageDecoder: ${e.message}")
                decodeSoftwareBitmap(uri, maxEdge)
            }
        } else {
            decodeSoftwareBitmap(uri, maxEdge)
        }
        var softwareCopy: Bitmap? = null
        try {
            // ContentResolver.loadThumbnail() on Android 10-15 returns a HARDWARE bitmap,
            // which throws IllegalStateException if passed directly to Bitmap.compress().
            val bitmap = if (rawBitmap.config == Bitmap.Config.HARDWARE) {
                val copied = rawBitmap.copy(Bitmap.Config.ARGB_8888, false)
                    ?: decodeSoftwareBitmap(uri, maxEdge)
                softwareCopy = copied
                copied
            } else {
                rawBitmap
            }
            val pipe = ParcelFileDescriptor.createPipe()
            var readDetached = false
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { out ->
                    val readFd = pipe[0].detachFd()
                    readDetached = true
                    // Transfer ownership of the read end to Rust before writing to a bounded pipe.
                    invoke.resolveObject(mapOf("fd" to readFd, "mime" to "image/jpeg"))
                    try {
                        bitmap.compress(Bitmap.CompressFormat.JPEG, if (edge == 0) 95 else 89, out)
                    } catch (_: java.io.IOException) {
                        // The viewer may close its end while navigating to another image.
                    }
                }
            } finally {
                if (!readDetached) {
                    try {
                        pipe[0].close()
                    } catch (_: Throwable) {
                    }
                }
            }
        } finally {
            softwareCopy?.let { if (it !== rawBitmap && !it.isRecycled) it.recycle() }
            if (!rawBitmap.isRecycled) rawBitmap.recycle()
        }
    }

    companion object {
        private const val TAG_NPU = "AperdexNPU"
        private const val DEFAULT_VOLUME = "external_primary"
        private val QUALCOMM_EXACT_MARKERS = setOf("qti", "qcom", "kalama", "pineapple", "sun", "lanai")
        private val QUALCOMM_PREFIX_MARKERS = listOf("sm8", "sm7", "sm6", "sdm")
        private val NEVER_PENDING = if (Build.VERSION.SDK_INT >= 30)
            "is_pending = 0 AND is_trashed = 0" else "is_pending = 0"
        private val SUPPORTED_MEDIA =
            "$NEVER_PENDING AND (${Media.MIME_TYPE} IS NULL OR LOWER(${Media.MIME_TYPE}) <> 'image/svg+xml') " +
                "AND LOWER(COALESCE(${Media.DISPLAY_NAME}, '')) NOT LIKE '%.svg'"
    }
}
