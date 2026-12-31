package gramtv.tv

import android.view.KeyEvent

/** So long Back has to be held. */
private const val HOLD_MS = 5_000L

/** So long after the last key the menu closes by itself: nobody may be left in it. */
private const val IDLE_MS = 60_000L

/** The remote's buttons, as far as the app tells them apart. */
enum class Key { Up, Down, Ok, Back, /** Volume and power: the TV's business. */ Tv, Other }

/** [code] is Android's number of the button. */
fun keyOf(code: Int) = when (code) {
    KeyEvent.KEYCODE_DPAD_UP -> Key.Up
    KeyEvent.KEYCODE_DPAD_DOWN -> Key.Down
    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> Key.Ok
    KeyEvent.KEYCODE_BACK -> Key.Back
    KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_VOLUME_MUTE, KeyEvent.KEYCODE_POWER -> Key.Tv
    else -> Key.Other
}

/** The maintenance menu, for whoever holds Back for five seconds. [chosen] comes when it is closed again, by itself too. */
class Menu(private val clock: Clock, private val screen: Screen, private val opened: () -> Unit, private val chosen: (Choice) -> Unit) {
    /** Null: closed. */
    private var marked: Choice? = null

    /** Calling one calls it off. */
    private var holding = {}
    private var idle = {}

    /** [again]: it is still held. That counts for nothing: a key may be stuck. */
    fun key(key: Key, down: Boolean, again: Boolean) {
        if (again) return
        // Whatever else is pressed or let go: it is no steady hold any more.
        letGo()
        if (!down) return
        val marked = marked
        if (marked == null) {
            if (key == Key.Back) holding = clock.after(HOLD_MS, ::open)
            return
        }
        when (key) {
            Key.Up -> mark(Choice.entries[maxOf(marked.ordinal - 1, 0)])
            Key.Down -> mark(Choice.entries[minOf(marked.ordinal + 1, Choice.entries.lastIndex)])
            Key.Ok -> choose(marked)
            Key.Back -> choose(Choice.Cancel)
            Key.Tv, Key.Other -> mark(marked)
        }
    }

    fun letGo() = holding()

    /** Without a choice. */
    fun close() {
        letGo()
        idle()
        if (marked != null) screen.menu(null)
        marked = null
    }

    private fun open() {
        opened()
        // The one that does no harm when somebody opened it by accident.
        mark(Choice.Cancel)
    }

    private fun mark(choice: Choice) {
        marked = choice
        screen.menu(choice)
        idle()
        idle = clock.after(IDLE_MS) { choose(Choice.Cancel) }
    }

    private fun choose(choice: Choice) {
        close()
        chosen(choice)
    }
}
