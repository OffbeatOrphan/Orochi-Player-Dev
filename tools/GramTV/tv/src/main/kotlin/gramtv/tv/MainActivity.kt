package gramtv.tv

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.SurfaceView
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.SubtitleView
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.system.exitProcess

/** The one screen: the video, its subtitles, and a card that covers both. It holds no rules; see [Controller]. */
class MainActivity : Activity() {
    private lateinit var tv: Controller
    private lateinit var server: HttpServer

    /** Something else stands in front: Android's settings, or another app. */
    private var covered = false

    /** True while GramTV owns the screen; background crashes exit without stealing focus from Settings. */
    @Volatile private var inFront = true

    /**
     * She never wakes the TV to anything but this app: whatever covers it when the TV goes off, it comes back in front meanwhile. Android
     * lets it do that because install.sh allows it to be shown over other apps.
     */
    private val screenOff = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (covered) startActivity(itself(context))
        }
    }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        inFront = true
        startAgainAfterACrash(applicationContext) { inFront }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val surface = SurfaceView(this)
        val frame = AspectRatioFrameLayout(this).apply { addView(surface, MATCH_PARENT, MATCH_PARENT) }
        val subtitles = SubtitleView(this).apply {
            setApplyEmbeddedStyles(false)
            setApplyEmbeddedFontSizes(false)
            setFractionalTextSize(0.08f)
            setStyle(
                CaptionStyleCompat(
                    Color.WHITE, 0xB0000000.toInt(), Color.TRANSPARENT, CaptionStyleCompat.EDGE_TYPE_OUTLINE, Color.BLACK, Typeface.DEFAULT_BOLD,
                ),
            )
        }
        val cover = CardView(this)
        val menu = MenuView(this)
        setContentView(
            FrameLayout(this).apply {
                setBackgroundColor(Color.BLACK)
                addView(frame, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT, Gravity.CENTER))
                addView(subtitles, MATCH_PARENT, MATCH_PARENT)
                addView(cover, MATCH_PARENT, MATCH_PARENT)
                addView(menu, MATCH_PARENT, MATCH_PARENT)
            },
        )

        val main = Handler(Looper.getMainLooper())
        val player = TvPlayer(this, surface, frame, subtitles)
        server = HttpServer(BuildConfig.SERVER, BuildConfig.VERSION_NAME) { main.post(it) }
        tv = Controller(
            player,
            server,
            object : Screen {
                override fun show(card: Card?) = cover.show(card)
                override fun menu(marked: Choice?) = menu.show(marked)
                override fun openSettings() = try {
                    startActivity(Intent(Settings.ACTION_SETTINGS))
                    true
                } catch (_: ActivityNotFoundException) {
                    false
                }
            },
            object : Clock {
                override fun now() = SystemClock.elapsedRealtime()
                override fun after(ms: Long, then: () -> Unit): () -> Unit {
                    val alarm = Runnable(then)
                    main.postDelayed(alarm, ms)
                    return { main.removeCallbacks(alarm) }
                }
            },
        )
        player.listener = tv
        registerReceiver(screenOff, IntentFilter(Intent.ACTION_SCREEN_OFF))
    }

    // Not onResume and onPause: a window that only passes in front must disturb nothing.
    override fun onStart() {
        super.onStart()
        inFront = true
        tv.start()
    }

    /** Back from Android's settings, or Home was pressed: that never reaches the app as a key, only as a short pause. */
    override fun onResume() {
        super.onResume()
        covered = false
        inFront = true
        tv.back()
    }

    override fun onPause() {
        // When the TV goes off this comes too, but then the screen is off already.
        covered = getSystemService(PowerManager::class.java).isInteractive
        if (covered) inFront = false
        super.onPause()
    }

    override fun onStop() {
        inFront = false
        tv.stop()
        super.onStop()
    }

    override fun onDestroy() {
        unregisterReceiver(screenOff)
        server.close()
        super.onDestroy()
    }

    /** Every button comes by here first, except those Android keeps: Home, Power and the Assistant. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        tv.key(keyOf(event.keyCode), event.action == KeyEvent.ACTION_DOWN, event.repeatCount > 0) || super.dispatchKeyEvent(event)

    override fun onWindowFocusChanged(focused: Boolean) {
        super.onWindowFocusChanged(focused)
        if (!focused) tv.letGo()
    }
}

/** Always opened as the home screen: in another way Android keeps it apart, and the Home button would open a second one. */
private fun itself(context: Context) =
    Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

/** In place of the system's error window. Restarts only when GramTV is in front, with URL paths redacted from logs. */
private fun startAgainAfterACrash(app: Context, isFront: () -> Boolean) {
    val crashed = AtomicBoolean(false)
    Thread.setDefaultUncaughtExceptionHandler { _, crash ->
        if (!crashed.compareAndSet(false, true)) return@setDefaultUncaughtExceptionHandler
        Log.e("GramTV", "crashed: ${redactError(crash)}")
        if (isFront()) {
            // One that crashes right away must not flicker.
            if (SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime() < 10_000) SystemClock.sleep(5_000)
            app.startActivity(itself(app).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK))
        }
        Process.killProcess(Process.myPid())
        exitProcess(1)
    }
}
