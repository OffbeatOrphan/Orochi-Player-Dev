package gramtv.tv

import android.content.Context
import android.graphics.Typeface
import android.graphics.text.LineBreaker
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.widget.TextView

// What the card and the menu have in common: Android's own font, bold, in sizes that are parts of the screen's height.

fun Context.part(ofHeight: Float) = (resources.displayMetrics.heightPixels * ofHeight).toInt()

fun Context.line(color: Int) = TextView(this).apply {
    setTextColor(getColor(color))
    typeface = Typeface.create("sans-serif", Typeface.BOLD)
    gravity = Gravity.CENTER
    includeFontPadding = false
    maxLines = 2
    ellipsize = TextUtils.TruncateAt.END
    // Two lines of about the same length, not a full one and a lone word.
    breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED
}

fun TextView.size(ofHeight: Float) = setTextSize(TypedValue.COMPLEX_UNIT_PX, resources.displayMetrics.heightPixels * ofHeight)
