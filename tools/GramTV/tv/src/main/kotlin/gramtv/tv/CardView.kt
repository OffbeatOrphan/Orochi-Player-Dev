package gramtv.tv

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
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

/**
 * The card before and between episodes, made like a greeting card: warm paper by lamplight, a greeting, what comes next and when, and a
 * signature in the corner. Words that are not there leave no gap. Every size is a part of the screen's height, so it looks the same on
 * every TV; the fonts are Android's own.
 */
class CardView(context: Context) : FrameLayout(context), Screen {
    private val screen = resources.displayMetrics
    private val cream = context.getColor(R.color.cream)
    private val gold = context.getColor(R.color.gold)
    private val serif = Typeface.create("serif", Typeface.NORMAL)

    private val greeting = line(cream, serif)
    private val heart = ImageView(context).apply { setImageResource(R.drawable.heart) }
    private val label = line(gold, Typeface.create("sans-serif-medium", Typeface.NORMAL)).apply {
        setText(R.string.up_next)
        letterSpacing = 0.2f
        size(0.05f)
    }
    private val name = line(cream, serif)
    private val countdown = line(gold, Typeface.create("sans-serif-light", Typeface.NORMAL)).apply {
        // Figures of one width: the line stands still while they change.
        fontFeatureSettings = "tnum"
        size(0.13f)
    }
    private val signature = line(gold, Typeface.create("serif", Typeface.ITALIC))

    init {
        background = GradientDrawable().apply {
            gradientType = GradientDrawable.RADIAL_GRADIENT
            colors = intArrayOf(context.getColor(R.color.lamplight), context.getColor(R.color.card))
            setGradientCenter(0.5f, 0.42f)
            gradientRadius = screen.widthPixels * 0.6f
        }
        val middle = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            val heartSize = part(0.045f)
            addView(greeting, below(0f))
            addView(heart, LinearLayout.LayoutParams(heartSize, heartSize).apply { topMargin = part(0.035f) })
            addView(label, below(0.04f))
            addView(name, below(0.012f))
            addView(countdown, below(0.015f))
        }
        addView(middle, LayoutParams(room(), MATCH_PARENT, Gravity.CENTER_HORIZONTAL).apply { bottomMargin = part(0.09f) })
        addView(
            signature,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, part(0.14f), part(0.075f)) },
        )
    }

    override fun show(card: Card?) {
        if (card == null) {
            animate().cancel()
            visibility = GONE
            return
        }
        val next = card as? Card.UpNext
        greeting.write(next?.greeting, 0.115f)
        heart.visibility = greeting.visibility
        label.visibility = if (next == null) GONE else VISIBLE
        name.write(next?.show ?: if (card is Card.OneMoment) context.getString(R.string.one_moment) else null, 0.1f)
        countdown.text = next?.seconds?.let { "${it / 60}:${"${it % 60}".padStart(2, '0')}" }
        // At zero its place stays, so that nothing jumps.
        countdown.visibility = if (next == null) GONE else VISIBLE
        signature.write(next?.signature ?: (card as? Card.OneMoment)?.signature, 0.062f, lines = 1)
        if (visibility == GONE) {
            // It comes gently after an episode, and goes at once when the next one begins.
            alpha = 0f
            animate().alpha(1f).duration = 800
        }
        visibility = VISIBLE
    }

    private fun part(ofHeight: Float) = (screen.heightPixels * ofHeight).toInt()

    /** The width words may take. TVs cut a little off at each side. */
    private fun room() = (screen.widthPixels * 0.84f).toInt()

    private fun below(gap: Float) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = part(gap) }

    private fun line(color: Int, font: Typeface) = TextView(context).apply {
        setTextColor(color)
        typeface = font
        gravity = Gravity.CENTER
        includeFontPadding = false
        ellipsize = TextUtils.TruncateAt.END
        // Two lines of about the same length, not a full one and a lone word.
        breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED
    }

    private fun TextView.size(ofHeight: Float) = setTextSize(TypedValue.COMPLEX_UNIT_PX, screen.heightPixels * ofHeight)

    /** In one line at the wished size, or a little smaller; a long one in two lines, as large as they allow. */
    private fun TextView.write(words: String?, ofHeight: Float, lines: Int = 2) {
        visibility = if (words.isNullOrEmpty()) View.GONE else View.VISIBLE
        if (words.isNullOrEmpty() || words == text.toString()) return
        text = words
        maxLines = lines
        val oneLine = SIZES.takeWhile { it >= 0.8f }.find { linesAt(words, ofHeight * it) == 1 }
        size(ofHeight * (oneLine ?: SIZES.find { linesAt(words, ofHeight * it) <= lines } ?: SIZES.last()))
    }

    private fun TextView.linesAt(words: String, ofHeight: Float): Int {
        val paint = TextPaint(paint).apply { textSize = screen.heightPixels * ofHeight }
        return StaticLayout.Builder.obtain(words, 0, words.length, paint, room()).build().lineCount
    }

    private companion object {
        val SIZES = listOf(1f, 0.9f, 0.8f, 0.7f, 0.6f, 0.5f)
    }
}
