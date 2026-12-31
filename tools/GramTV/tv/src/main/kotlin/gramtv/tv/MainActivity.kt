package gramtv.tv

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.SubtitleView
import kotlin.system.exitProcess

/** The one screen: the video, its subtitles, and a card that covers both. It holds no rules; see [Controller]. */
class MainActivity : Activity() {
    private lateinit var tv: Controller

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        startAgainAfterACrash(applicationContext)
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
        val cover = TextView(this).apply {
            setBackgroundColor(getColor(R.color.card))
            setTextColor(getColor(R.color.card_text))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 56f)
            gravity = Gravity.CENTER
        }
        setContentView(
            FrameLayout(this).apply {
                setBackgroundColor(Color.BLACK)
                addView(frame, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT, Gravity.CENTER))
                addView(subtitles, MATCH_PARENT, MATCH_PARENT)
                addView(cover, MATCH_PARENT, MATCH_PARENT)
            },
        )

        val main = Handler(Looper.getMainLooper())
        val player = TvPlayer(this, surface, frame, subtitles)
        tv = Controller(
            player,
            HttpServer(BuildConfig.SERVER, BuildConfig.VERSION_NAME) { main.post(it) },
            object : Screen {
                override fun show(card: Card?) {
                    cover.visibility = if (card == null) View.GONE else View.VISIBLE
                    when (card) {
                        is Card.UpNext -> cover.text = getString(R.string.up_next, card.show)
                        Card.OneMoment -> cover.text = getString(R.string.one_moment)
                        null -> {}
                    }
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
    }

    // Not onResume and onPause: a window that only passes in front must disturb nothing.
    override fun onStart() {
        super.onStart()
        tv.start()
    }

    override fun onStop() {
        tv.stop()
        super.onStop()
    }
}

/** In place of the system's error window. The app is still in front here, so Android 11 lets it open its own screen again. */
private fun startAgainAfterACrash(app: Context) = Thread.setDefaultUncaughtExceptionHandler { _, crash ->
    Log.e("GramTV", "crashed", crash)
    // One that crashes right away must not flicker.
    if (SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime() < 10_000) SystemClock.sleep(5_000)
    app.startActivity(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
    Process.killProcess(Process.myPid())
    exitProcess(1)
}
