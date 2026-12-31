package gramtv.tv

import android.content.Context
import android.graphics.Typeface
import android.graphics.text.LineBreaker
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/** The largest each may be, as parts of the screen's height. */
private const val GREETING = 0.15f
private const val LABEL = 0.062f
private const val NAME = 0.15f
private const val COUNTDOWN = 0.2f
private const val SIGNATURE = 0.075f

/**
 * The card before and between episodes: a greeting, what comes next and when, and a signature in the corner. It is made to be read by old
 * eyes from across the room: bold plain letters, as large as the words allow, white and gold on cardinal red. Words that are not there
 * leave no gap. Every size is a part of the screen's height, so it looks the same on every TV; the font is Android's own.
 */
class CardView(context: Context) : FrameLayout(context), Screen {
    private val screen = resources.displayMetrics
    private val white = context.getColor(R.color.white)
    private val gold = context.getColor(R.color.gold)

    private val greeting = line(white)
    private val heart = ImageView(context).apply { setImageResource(R.drawable.heart) }
    private val label = line(gold).apply {
        setText(R.string.up_next)
        letterSpacing = 0.15f
    }
    private val name = line(white)
    // Figures of one width: the line stands still while they change.
    private val countdown = line(gold).apply { fontFeatureSettings = "tnum" }
    private val signature = line(gold).apply { maxLines = 1 }
    private val middle = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
    }

    /** The words the sizes were chosen for. */
    private var fitted: List<String?>? = null

    init {
        setBackgroundResource(R.drawable.paper)
        val heartSize = part(0.065f)
        middle.addView(greeting, below(0f))
        middle.addView(heart, LinearLayout.LayoutParams(heartSize, heartSize).apply { topMargin = part(0.02f) })
        middle.addView(label, below(0.025f))
        middle.addView(name, below(0.005f))
        middle.addView(countdown, below(0f))
        addView(middle, LayoutParams(room(), height(), Gravity.CENTER_HORIZONTAL).apply { topMargin = part(0.04f) })
        addView(
            signature,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, part(0.14f), part(0.06f)) },
        )
    }

    override fun show(card: Card?) {
        if (card == null) {
            animate().cancel()
            visibility = GONE
            return
        }
        val next = card as? Card.UpNext
        greeting.write(next?.greeting)
        heart.visibility = greeting.visibility
        label.visibility = if (next == null) GONE else VISIBLE
        name.write(next?.show ?: if (card is Card.OneMoment) context.getString(R.string.one_moment) else null)
        countdown.text = next?.seconds?.let { "${it / 60}:${"${it % 60}".padStart(2, '0')}" }
        // At zero its place stays, so that nothing jumps.
        countdown.visibility = if (next == null) GONE else VISIBLE
        signature.write(next?.signature ?: (card as? Card.OneMoment)?.signature)
        fit()
        if (visibility == GONE) {
            // It comes gently after an episode, and goes at once when the next one begins.
            alpha = 0f
            animate().alpha(1f).duration = 800
        }
        visibility = VISIBLE
    }

    /** Each text as large as its two lines allow, and then all of them a little smaller until they fit below each other. */
    private fun fit() {
        val words = listOf(greeting, name, signature).map { it.words }
        if (words == fitted) return
        fitted = words
        signature.size(signature.fitting(SIGNATURE, lines = 1))
        val greetingSize = greeting.fitting(GREETING, lines = 2)
        val nameSize = name.fitting(NAME, lines = 2)
        for (scale in SCALES) {
            greeting.size(greetingSize * scale)
            label.size(LABEL * maxOf(scale, 0.8f))
            name.size(nameSize * scale)
            countdown.size(COUNTDOWN * scale)
            middle.measure(MeasureSpec.makeMeasureSpec(room(), MeasureSpec.EXACTLY), MeasureSpec.UNSPECIFIED)
            if (middle.measuredHeight <= height()) return
        }
    }

    /** The largest size up to [wished] at which the words take no more than [lines] and no word is torn apart. */
    private fun TextView.fitting(wished: Float, lines: Int): Float {
        val words = words ?: return wished
        return wished * (SCALES.find { scale ->
            val paint = TextPaint(paint).apply { textSize = screen.heightPixels * wished * scale }
            words.split(' ').all { paint.measureText(it) <= room() } &&
                StaticLayout.Builder.obtain(words, 0, words.length, paint, room()).build().lineCount <= lines
        } ?: SCALES.last())
    }

    private val TextView.words get() = text.toString().takeIf { visibility == View.VISIBLE }

    private fun part(ofHeight: Float) = (screen.heightPixels * ofHeight).toInt()

    /** The width words may take. TVs cut a little off at each side. */
    private fun room() = (screen.widthPixels * 0.86f).toInt()

    /** What is left above the signature. */
    private fun height() = part(0.8f)

    private fun below(gap: Float) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = part(gap) }

    private fun line(color: Int) = TextView(context).apply {
        setTextColor(color)
        typeface = Typeface.create("sans-serif", Typeface.BOLD)
        gravity = Gravity.CENTER
        includeFontPadding = false
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        // Two lines of about the same length, not a full one and a lone word.
        breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED
    }

    private fun TextView.size(ofHeight: Float) = setTextSize(TypedValue.COMPLEX_UNIT_PX, screen.heightPixels * ofHeight)

    private fun TextView.write(words: String?) {
        visibility = if (words.isNullOrEmpty()) View.GONE else View.VISIBLE
        if (!words.isNullOrEmpty() && words != text.toString()) text = words
    }

    private companion object {
        val SCALES = (20 downTo 6).map { it / 20f }
    }
}
