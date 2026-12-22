package ai.allrounder.companion.shell

import android.app.ActivityOptions
import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.Bundle
import android.os.PowerManager
import android.view.Surface
import androidx.annotation.Keep
import java.util.concurrent.TimeUnit

@Keep
class ShellUserService @Keep constructor(private val context: Context) : IAllrounderShell.Stub() {
    private val displays = mutableMapOf<Int, VirtualDisplay>()

    override fun createDisplay(surface: Surface, width: Int, height: Int, densityDpi: Int): Bundle {
        require(width in 320..2560 && height in 480..4096 && densityDpi in 72..1000)
        val manager = context.getSystemService(DisplayManager::class.java)
        val trustedFlags = DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY or
            DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION or TRUSTED_FLAG or OWN_FOCUS_FLAG
        val (display, fallback) = try {
            (manager.createVirtualDisplay("ALLROUNDER-background", width, height, densityDpi, surface, trustedFlags, null, null)
                ?: error("Virtual display unavailable")) to false
        } catch (_: SecurityException) {
            val safeFlags = DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY or
                DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION
            (manager.createVirtualDisplay("ALLROUNDER-background-fallback", width, height, densityDpi, surface, safeFlags, null, null)
                ?: error("Fallback virtual display unavailable")) to true
        }
        displays[display.display.displayId] = display
        return Bundle().apply {
            putInt("displayId", display.display.displayId)
            putBoolean("fallbackMode", fallback)
        }
    }

    override fun releaseDisplay(displayId: Int): Boolean =
        displays.remove(displayId)?.let { it.release(); true } ?: false

    override fun launchApp(packageName: String, displayId: Int): Boolean {
        val intent = context.packageManager.getLaunchIntentForPackage(packageName) ?: return false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val options = ActivityOptions.makeBasic().setLaunchDisplayId(displayId).toBundle()
        context.startActivity(intent, options)
        return true
    }

    override fun injectTap(displayId: Int, x: Int, y: Int): Boolean {
        if (x !in 0..4095 || y !in 0..4095) return false
        return shellInput(listOf("input", "-d", displayId.toString(), "tap", x.toString(), y.toString()))
    }

    override fun injectScroll(displayId: Int, x: Int, y: Int, deltaY: Int): Boolean {
        if (x !in 0..4095 || y !in 0..4095 || deltaY !in -2000..2000 || deltaY == 0) return false
        val toY = (y - deltaY).coerceIn(0, 4095)
        return shellInput(listOf("input", "-d", displayId.toString(), "swipe", x.toString(), y.toString(), x.toString(), toY.toString(), "350"))
    }

    override fun injectBack(displayId: Int): Boolean =
        shellInput(listOf("input", "-d", displayId.toString(), "keyevent", "4"))

    override fun keepAlive(displayId: Int): Boolean = try {
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val method = PowerManager::class.java.getDeclaredMethod(
            "userActivity", Long::class.javaPrimitiveType, Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType, Int::class.javaPrimitiveType
        )
        method.isAccessible = true
        method.invoke(power, android.os.SystemClock.uptimeMillis(), 2, 0, displayId)
        true
    } catch (_: Exception) {
        false
    }

    override fun destroy() {
        displays.values.forEach { it.release() }
        displays.clear()
        Thread { System.exit(0) }.start()
    }

    private fun shellInput(args: List<String>): Boolean = try {
        val process = Runtime.getRuntime().exec(args.toTypedArray())
        process.waitFor(2, TimeUnit.SECONDS) && process.exitValue() == 0
    } catch (_: Exception) {
        false
    }

    companion object {
        private const val TRUSTED_FLAG = 1 shl 10
        private const val OWN_FOCUS_FLAG = 1 shl 14
    }
}
