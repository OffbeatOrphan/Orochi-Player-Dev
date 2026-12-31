package gramtv.tv

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.LinearLayout

/** The maintenance menu, in the look of the card, over the darkened picture. It only draws: the keys are the controller's. */
class MenuView(context: Context) : FrameLayout(context) {
    private val buttons = mapOf(
        Choice.Reload to R.string.menu_reload,
        Choice.Settings to R.string.menu_settings,
        Choice.Cancel to R.string.menu_cancel,
    ).mapValues { (_, words) ->
        context.line(R.color.white).apply {
            setText(words)
            size(0.07f)
            background = GradientDrawable().apply { cornerRadius = context.part(0.025f).toFloat() }
            setPadding(0, context.part(0.03f), 0, context.part(0.03f))
        }
    }

    init {
        setBackgroundColor(0xB0000000.toInt())
        visibility = GONE
        val panel = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.paper)
            val edge = context.part(0.06f)
            setPadding(edge, edge, edge, edge)
            val title = context.line(R.color.gold).apply {
                setText(R.string.menu)
                size(0.05f)
                letterSpacing = 0.15f
            }
            addView(title, LinearLayout.LayoutParams(context.part(0.95f), WRAP_CONTENT))
            for (button in buttons.values) {
                addView(button, LinearLayout.LayoutParams(context.part(0.95f), WRAP_CONTENT).apply { topMargin = context.part(0.03f) })
            }
        }
        addView(panel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
    }

    fun show(marked: Choice?) {
        visibility = if (marked == null) GONE else VISIBLE
        for ((choice, button) in buttons) {
            (button.background as GradientDrawable).setColor(context.getColor(if (choice == marked) R.color.white else android.R.color.transparent))
            button.setTextColor(context.getColor(if (choice == marked) R.color.deep_red else R.color.white))
        }
    }
}
