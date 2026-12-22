package ai.allrounder.companion.shell

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import android.os.IBinder
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import rikka.shizuku.Shizuku
import kotlin.coroutines.resume

data class DisplayHandle(val id: Int, val fallbackMode: Boolean)

object VirtualDisplayManager {
    @Volatile private var shell: IAllrounderShell? = null
    @Volatile private var connection: ServiceConnection? = null
    @Volatile private var serviceArgs: Shizuku.UserServiceArgs? = null
    @Volatile private var frameReader: ImageReader? = null
    @Volatile private var activeDisplayId = -1
    private val lock = Any()

    fun hasShizukuPermission(): Boolean =
        Shizuku.pingBinder() && Shizuku.checkSelfPermission() == android.content.pm.PackageManager.PERMISSION_GRANTED

    fun requestShizukuPermission(activity: android.app.Activity) {
        if (Shizuku.pingBinder() && Shizuku.checkSelfPermission() != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            Shizuku.requestPermission(7215)
        }
    }

    suspend fun create(context: Context): DisplayHandle = withContext(Dispatchers.IO) {
        val reader = ImageReader.newInstance(1080, 1920, PixelFormat.RGBA_8888, 2)
        reader.setOnImageAvailableListener({ source -> source.acquireLatestImage()?.close() }, Handler(Looper.getMainLooper()))
        synchronized(lock) {
            check(frameReader == null) { "A virtual display task is already active" }
            frameReader = reader
        }
        try {
            val service = withTimeout(10_000) { bind(context) }
            val response = service.createDisplay(reader.surface, 1080, 1920, 240)
            val handle = DisplayHandle(response.getInt("displayId"), response.getBoolean("fallbackMode"))
            activeDisplayId = handle.id
            startKeepAlive(service, handle.id)
            handle
        } catch (error: Exception) {
            reader.close()
            frameReader = null
            unbindShell()
            throw error
        }
    }

    suspend fun release(id: Int) = withContext(Dispatchers.IO) {
        if (activeDisplayId != id) return@withContext
        shell?.releaseDisplay(id)
        frameReader?.close()
        frameReader = null
        activeDisplayId = -1
        unbindShell()
    }

    suspend fun launch(packageName: String, displayId: Int): Boolean =
        withContext(Dispatchers.IO) { bindOrNull()?.launchApp(packageName, displayId) == true }

    suspend fun back(displayId: Int): Boolean =
        withContext(Dispatchers.IO) { bindOrNull()?.injectBack(displayId) == true }

    suspend fun tap(displayId: Int, x: Int, y: Int): Boolean =
        withContext(Dispatchers.IO) { bindOrNull()?.injectTap(displayId, x, y) == true }

    suspend fun scroll(displayId: Int, x: Int, y: Int, deltaY: Int): Boolean =
        withContext(Dispatchers.IO) { bindOrNull()?.injectScroll(displayId, x, y, deltaY) == true }

    private suspend fun bind(context: Context): IAllrounderShell =
        bindOrNull() ?: suspendCancellableCoroutine { continuation ->
            val args = Shizuku.UserServiceArgs(
                ComponentName(context.packageName, ShellUserService::class.java.name)
            ).version(1).daemon(false).processNameSuffix("allrounder_shell").tag("allrounder-shell")
            serviceArgs = args
            val conn = object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                    shell = IAllrounderShell.Stub.asInterface(binder)
                    val current = shell
                    if (continuation.isActive && current != null) continuation.resume(current)
                }
                override fun onServiceDisconnected(name: ComponentName?) { shell = null }
            }
            connection = conn
            Shizuku.bindUserService(args, conn)
            continuation.invokeOnCancellation {
                runCatching { Shizuku.unbindUserService(args, conn, false) }
            }
        }

    private fun bindOrNull(): IAllrounderShell? = shell?.takeIf { it.asBinder().isBinderAlive }

    private fun unbindShell() {
        val args = serviceArgs
        val conn = connection
        if (args != null && conn != null) runCatching { Shizuku.unbindUserService(args, conn, true) }
        shell = null
        serviceArgs = null
        connection = null
    }

    private fun startKeepAlive(service: IAllrounderShell, displayId: Int) {
        Thread({
            while (frameReader != null && service.asBinder().isBinderAlive) {
                runCatching { service.keepAlive(displayId) }
                Thread.sleep(8_000)
            }
        }, "allrounder-display-keepalive").apply { isDaemon = true; start() }
    }
}
