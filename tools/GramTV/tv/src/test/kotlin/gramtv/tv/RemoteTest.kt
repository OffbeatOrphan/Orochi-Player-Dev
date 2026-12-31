package gramtv.tv

import android.view.KeyEvent.KEYCODE_BACK
import android.view.KeyEvent.KEYCODE_DPAD_CENTER
import android.view.KeyEvent.KEYCODE_DPAD_DOWN
import android.view.KeyEvent.KEYCODE_DPAD_UP
import android.view.KeyEvent.KEYCODE_ENTER
import android.view.KeyEvent.KEYCODE_POWER
import android.view.KeyEvent.KEYCODE_VOLUME_DOWN
import android.view.KeyEvent.KEYCODE_VOLUME_MUTE
import android.view.KeyEvent.KEYCODE_VOLUME_UP
import org.junit.Assert.assertEquals
import org.junit.Test

/** The remote: what she presses does nothing, and Back held for five seconds opens the maintenance menu. */
class RemoteTest {
    private val home = Home()
    private val tv = home.tv
    private val player = home.player
    private val server = home.server
    private val screen = home.screen

    /** True: the app keeps the key to itself. */
    private fun down(code: Int, again: Boolean = false) = tv.key(keyOf(code), down = true, again)
    private fun up(code: Int) = tv.key(keyOf(code), down = false)
    private fun press(code: Int) = down(code).also { up(code) }

    /** As a remote does it: down, then again and again while it is held. */
    private fun hold(code: Int, ms: Long) {
        down(code)
        repeat((ms / 100).toInt()) {
            home.pass(100)
            down(code, again = true)
        }
    }

    private val everyKey = 0..400

    @Test
    fun `only volume, mute and power are left to the TV`() {
        home.playing()
        val left = everyKey.filter { !down(it) or !up(it) }
        assertEquals(listOf(KEYCODE_VOLUME_UP, KEYCODE_VOLUME_DOWN, KEYCODE_POWER, KEYCODE_VOLUME_MUTE), left)
    }

    @Test
    fun `no key changes anything while an episode plays, on a card, or on One moment`() {
        fun nothingHappens() {
            val before = listOf(screen.card, player.current, player.moving, server.asked.size, server.events.size)
            everyKey.forEach { down(it) }
            everyKey.forEach { down(it, again = true) }
            everyKey.forEach { up(it) }
            everyKey.forEach { press(it) }
            assertEquals(before, listOf(screen.card, player.current, player.moving, server.asked.size, server.events.size))
            assertEquals(null, screen.menu)
        }
        server.reachable = false
        tv.start()
        assertEquals(Card.OneMoment(), screen.card)
        nothingHappens()

        server.reachable = true
        server.plays += Next.Ready(episode("a"))
        home.pass(15_000)
        assertEquals(Card.UpNext("Harbor Lights", null), screen.card)
        nothingHappens()

        home.picture()
        assertEquals(true, player.moving)
        nothingHappens()
    }

    @Test
    fun `Back held for five seconds opens the menu, and the episode waits behind it`() {
        home.playing()
        hold(KEYCODE_BACK, 4_900)
        assertEquals(null, screen.menu)
        assertEquals(true, player.moving)
        home.pass(100)
        assertEquals("the harmless one is chosen", Choice.Cancel, screen.menu)
        assertEquals(false, player.moving)
        up(KEYCODE_BACK)
        assertEquals("letting go does not close it", Choice.Cancel, screen.menu)
    }

    @Test
    fun `letting go of Back early does nothing, and neither do many short presses`() {
        home.playing()
        hold(KEYCODE_BACK, 4_900)
        up(KEYCODE_BACK)
        repeat(20) {
            hold(KEYCODE_BACK, 400)
            up(KEYCODE_BACK)
        }
        home.pass(10_000)
        assertEquals(null, screen.menu)
        assertEquals(true, player.moving)
    }

    @Test
    fun `Back among other keys is no steady hold, as when somebody sits on the remote`() {
        home.playing()
        hold(KEYCODE_BACK, 2_000)
        down(KEYCODE_DPAD_DOWN)
        home.pass(10_000)
        assertEquals(null, screen.menu)
        up(KEYCODE_DPAD_DOWN)
        up(KEYCODE_BACK)

        hold(KEYCODE_BACK, 2_000)
        press(KEYCODE_VOLUME_UP)
        home.pass(10_000)
        assertEquals(null, screen.menu)
    }

    @Test
    fun `a hold that something else interrupts is none`() {
        home.playing()
        hold(KEYCODE_BACK, 2_000)
        tv.letGo()
        home.pass(10_000)
        assertEquals(null, screen.menu)

        hold(KEYCODE_BACK, 2_000)
        tv.stop()
        home.pass(10_000)
        assertEquals(null, screen.menu)
    }

    private fun open() {
        hold(KEYCODE_BACK, 5_000)
        up(KEYCODE_BACK)
        assertEquals(Choice.Cancel, screen.menu)
    }

    @Test
    fun `up and down move through the menu and stop at its ends`() {
        home.playing()
        open()
        val marked = listOf(KEYCODE_DPAD_DOWN, KEYCODE_DPAD_UP, KEYCODE_DPAD_UP, KEYCODE_DPAD_UP, KEYCODE_DPAD_DOWN).map { press(it); screen.menu }
        assertEquals(listOf(Choice.Cancel, Choice.Settings, Choice.Reload, Choice.Reload, Choice.Settings), marked)
        hold(KEYCODE_DPAD_UP, 1_000)
        assertEquals("one press, one step", Choice.Reload, screen.menu)
    }

    @Test
    fun `after Cancel, or Back, the episode goes on where it was, and nobody takes the wait for a stall`() {
        home.playing()
        home.pass(60_000)
        for (key in listOf(KEYCODE_DPAD_CENTER, KEYCODE_ENTER, KEYCODE_BACK)) {
            open()
            val at = player.positionMs
            home.pass(50_000)
            assertEquals(at, player.positionMs)
            press(key)
            assertEquals(null, screen.menu)
            assertEquals(true, player.moving)
            home.pass(1_000)
            assertEquals(at + 1_000, player.positionMs)
        }
        assertEquals(listOf("http://192.0.2.1/a"), player.opened)
        assertEquals(listOf("started"), server.events.map { it.what })
    }

    @Test
    fun `the Back that closes the menu does not open it again while it is held`() {
        home.playing()
        open()
        hold(KEYCODE_BACK, 10_000)
        assertEquals(null, screen.menu)
        assertEquals(true, player.moving)
    }

    @Test
    fun `the menu closes by itself a minute after the last key, even when one is stuck`() {
        home.playing()
        open()
        home.pass(59_000)
        press(KEYCODE_VOLUME_UP)
        home.pass(59_000)
        assertEquals(Choice.Cancel, screen.menu)
        hold(KEYCODE_DPAD_UP, 59_900)
        assertEquals(Choice.Settings, screen.menu)
        home.pass(100)
        assertEquals(null, screen.menu)
        assertEquals(true, player.moving)
        assertEquals(0, screen.settings)
    }

    @Test
    fun `while the menu is open no episode begins behind it`() {
        server.settings = Settings(upNextMs = 60_000, welcomeMs = 30_000)
        server.plays += Next.Ready(episode("a"))
        tv.start()
        home.pass(10_000)
        home.picture()
        open()
        home.pass(40_000)
        assertEquals("the countdown is over", Card.UpNext("Harbor Lights", null, null, null), screen.card)
        assertEquals(false, player.moving)
        press(KEYCODE_DPAD_CENTER)
        assertEquals(true, player.moving)
        assertEquals(null, screen.card)
    }

    @Test
    fun `a menu closed before the countdown is over leaves it as it was`() {
        server.settings = Settings(welcomeMs = 30_000)
        server.plays += Next.Ready(episode("a"))
        tv.start()
        home.pass(10_000)
        home.picture()
        open()
        press(KEYCODE_DPAD_CENTER)
        home.pass(14_900)
        assertEquals(false, player.moving)
        home.pass(100)
        assertEquals(true, player.moving)
    }

    @Test
    fun `an episode that breaks behind the menu is replaced there, and begins when the menu closes`() {
        home.playing()
        open()
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        tv.onError("the connection broke")
        home.picture()
        home.pass(5_000)
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals(false, player.moving)
        press(KEYCODE_DPAD_CENTER)
        assertEquals(true, player.moving)
    }

    @Test
    fun `the menu gives a video that shows no picture no more time`() {
        server.plays += Next.Ready(episode("a"))
        tv.start()
        home.pass(10_000)
        open()
        press(KEYCODE_BACK)
        home.pass(5_500)
        assertEquals("failed", server.events.single().what)
    }

    @Test
    fun `Reload Schedule drops what plays and asks what plays now`() {
        home.playing()
        open()
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        repeat(2) { press(KEYCODE_DPAD_UP) }
        press(KEYCODE_DPAD_CENTER)
        assertEquals(null, screen.menu)
        assertEquals(Card.UpNext("Corner Bakery", null), screen.card)
        assertEquals(FakeServer.Asked(after = null, wake = false, inMs = 0), server.asked.last())
        home.picture()
        assertEquals(true, player.moving)
        assertEquals("http://192.0.2.1/b", player.current)
    }

    @Test
    fun `Reload Schedule on a card does not use up the episode that waits there`() {
        server.settings = Settings(welcomeMs = 15_000)
        server.plays += Next.Ready(episode("a"))
        tv.start()
        home.picture()
        open()
        repeat(2) { press(KEYCODE_DPAD_UP) }
        press(KEYCODE_DPAD_CENTER)
        assertEquals("not: what comes after it", null, server.asked.last().after)
        home.picture()
        assertEquals("http://192.0.2.1/a", player.current)
        assertEquals(true, player.moving)
    }

    private fun openSettings() {
        open()
        press(KEYCODE_DPAD_UP)
        press(KEYCODE_DPAD_CENTER)
    }

    @Test
    fun `Android's settings open with the episode paused, and coming back it goes on where it was`() {
        home.playing()
        home.pass(60_000)
        openSettings()
        assertEquals(1, screen.settings)
        assertEquals(null, screen.menu)
        val at = player.positionMs
        home.pass(600_000)
        assertEquals("nobody watches it", at, player.positionMs)
        assertEquals("menu", server.beats.last().state)
        tv.back()
        assertEquals(true, player.moving)
        home.pass(5_000)
        assertEquals(at + 5_000, player.positionMs)
        assertEquals(listOf("started"), server.events.map { it.what })
    }

    @Test
    fun `settings that cover the whole screen are like turning the TV off, and coming back it plays what is on now`() {
        home.playing()
        openSettings()
        tv.stop()
        server.plays += Next.Ready(episode("b"))
        tv.start()
        tv.back()
        home.picture()
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals(true, player.moving)
    }

    @Test
    fun `a TV without Android's settings goes on playing`() {
        screen.hasSettings = false
        home.playing()
        openSettings()
        assertEquals(null, screen.menu)
        assertEquals(true, player.moving)
    }

    @Test
    fun `Home closes the menu, and does nothing else`() {
        home.playing()
        tv.back()
        assertEquals(true, player.moving)
        open()
        tv.back()
        assertEquals(null, screen.menu)
        assertEquals(true, player.moving)
    }

    @Test
    fun `turned off with the menu open, the TV comes back without it`() {
        home.playing()
        open()
        tv.stop()
        assertEquals(null, screen.menu)
        assertEquals("nothing runs on", 0, home.clock.pending)
        server.plays += Next.Ready(episode("b"))
        tv.start()
        home.picture()
        assertEquals(true, player.moving)
    }

    @Test
    fun `the server hears that the menu is open`() {
        home.playing()
        open()
        home.pass(5_000)
        assertEquals("menu", server.beats.last().state)
        assertEquals("a", server.beats.last().playId)
        assertEquals(player.positionMs, server.beats.last().positionMs)
        press(KEYCODE_BACK)
        home.pass(5_000)
        assertEquals("playing", server.beats.last().state)
    }

    @Test
    fun `a button of the page is obeyed behind the menu, which stays`() {
        home.playing()
        open()
        server.plays += Next.Ready(episode("b"))
        server.commands += Command("c1", "skip")
        home.pass(5_000)
        home.picture()
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals(Choice.Cancel, screen.menu)
        assertEquals(false, player.moving)
        press(KEYCODE_DPAD_CENTER)
        assertEquals(true, player.moving)
    }
}
