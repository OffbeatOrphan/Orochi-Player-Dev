package gramtv.tv

import org.junit.Assert.assertEquals
import org.junit.Test

class ControllerTest {
    private val home = Home()
    private val tv = home.tv
    private val player = home.player
    private val server = home.server
    private val screen = home.screen

    @Test
    fun `the app comes to the front and plays what the server says, from its beginning`() {
        server.plays += Next.Ready(episode("a", "Harbor Lights"))
        tv.start()
        assertEquals(listOf(FakeServer.Asked(after = null, wake = true)), server.asked)
        assertEquals("http://192.0.2.1/a", player.current)
        assertEquals(Card.UpNext("Harbor Lights"), screen.card)

        home.picture()
        assertEquals(null, screen.card)
        assertEquals(listOf(PlayEvent("a", "started", 0, HALF_HOUR)), server.events)
    }

    @Test
    fun `from one episode to the next - asked early, loaded late, and it plays the moment the card goes`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(241_000)
        assertEquals(1, server.asked.size)
        home.until(240_000)
        assertEquals(FakeServer.Asked(after = "a", wake = false, inMs = 240_000), server.asked.last())
        home.until(21_000)
        assertEquals("ready at the server, and not loaded yet", null, player.queued)
        home.until(20_000)
        assertEquals("http://192.0.2.1/b", player.queued)
        assertEquals("http://192.0.2.1/a", player.current)
        assertEquals(null, screen.card)

        home.end()
        assertEquals(PlayEvent("a", "ended", HALF_HOUR, HALF_HOUR), server.events.last())
        assertEquals(Card.UpNext("Corner Bakery"), screen.card)
        assertEquals("behind the card", "http://192.0.2.1/b", player.current)
        home.pass(200)
        home.picture()
        home.pass(4_700)
        assertEquals("it waits on its first picture", false, player.moving)
        assertEquals(Card.UpNext("Corner Bakery"), screen.card)
        home.pass(100)
        assertEquals(true, player.moving)
        assertEquals(null, screen.card)
        assertEquals(PlayEvent("b", "started", 0, HALF_HOUR), server.events.last())
        assertEquals(2, server.asked.size)
    }

    @Test
    fun `the card stays longer only while the next one is not ready`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.end()
        home.pass(7_000)
        assertEquals(Card.UpNext("Corner Bakery"), screen.card)
        home.picture()
        assertEquals(true, player.moving)
        assertEquals(null, screen.card)
    }

    @Test
    fun `the settings of the server decide when each of it happens`() {
        server.settings = Settings(prepareMs = 60_000, prewarmMs = 40_000, upNextMs = 1_000)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b"))
        home.until(61_000)
        assertEquals(1, server.asked.size)
        home.until(60_000)
        assertEquals(2, server.asked.size)
        home.until(41_000)
        assertEquals(null, player.queued)
        home.until(40_000)
        assertEquals("http://192.0.2.1/b", player.queued)
        home.end()
        home.picture()
        home.pass(1_000)
        assertEquals(true, player.moving)
    }

    @Test
    fun `while the server prepares the next one it hears each time how long this one still runs`() {
        home.playing(episode("a"))
        repeat(2) { server.plays += Next.Preparing("Corner Bakery", retryMs = 5_000) }
        server.plays += Next.Ready(episode("b"))
        home.until(200_000)
        assertEquals(listOf(240_000L, 235_000L, 230_000L), server.asked.drop(1).map { it.inMs })
    }

    @Test
    fun `an episode that fails when the next one is already known goes over to it`() {
        home.playing(episode("a"), durationMs = 600_000)
        server.plays += Next.Ready(episode("b"))
        home.until(200_000)
        tv.onError("the video cannot be read")
        assertEquals("failed", server.events.last().what)
        assertEquals("http://192.0.2.1/b", player.current)
        home.picture()
        home.pass(5_000)
        assertEquals(PlayEvent("b", "started", 0, HALF_HOUR), server.events.last())
        assertEquals(2, server.asked.size)
    }

    @Test
    fun `while the next episode is being prepared its show is named, and the server is asked again`() {
        server.plays += Next.Preparing("Harbor Lights", retryMs = 2_000)
        server.plays += Next.Ready(episode("a"))
        tv.start()
        assertEquals(Card.UpNext("Harbor Lights"), screen.card)
        assertEquals(null, player.current)
        home.pass(1_900)
        assertEquals(1, server.asked.size)
        home.pass(100)
        assertEquals("http://192.0.2.1/a", player.current)
        assertEquals("the wake was heard the first time", listOf(true, false), server.asked.map { it.wake })
    }

    @Test
    fun `an episode that ends before the next one is ready waits with that show's name`() {
        home.playing(episode("a"))
        server.plays += Next.Preparing("Corner Bakery", retryMs = 250_000)
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.end()
        assertEquals(Card.UpNext("Corner Bakery"), screen.card)
        assertEquals("asked again at the end, not only when the retry is due", "http://192.0.2.1/b", player.current)
        home.picture()
        home.pass(300_000)
        assertEquals("the old retry is off", 3, server.asked.size)
    }

    @Test
    fun `no server, no answer - One moment, every 15 seconds again, and it goes on by itself`() {
        server.reachable = false
        tv.start()
        assertEquals(Card.OneMoment, screen.card)
        home.pass(14_900)
        assertEquals(1, server.asked.size)
        home.pass(100)
        assertEquals(2, server.asked.size)
        home.pass(150_000)
        assertEquals(12, server.asked.size)
        assertEquals(Card.OneMoment, screen.card)

        server.reachable = true
        server.plays += Next.Waiting(retryMs = 15_000)
        server.plays += Next.Ready(episode("a"))
        home.pass(15_000)
        assertEquals("still the first call the server hears after the wake", true, server.asked.last().wake)
        assertEquals(Card.OneMoment, screen.card)
        home.pass(15_000)
        assertEquals("http://192.0.2.1/a", player.current)
        assertEquals(false, server.asked.last().wake)
    }

    @Test
    fun `the server away while an episode plays disturbs nothing until its end`() {
        home.playing(episode("a"))
        server.reachable = false
        home.until(100)
        assertEquals(null, screen.card)
        assertEquals("http://192.0.2.1/a", player.current)
        home.end()
        assertEquals(Card.OneMoment, screen.card)

        server.reachable = true
        server.plays += Next.Ready(episode("b"))
        home.pass(15_000)
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals("what happened is told before what comes next is asked", listOf("ended a", "next after a"), server.calls.takeLast(2))
    }

    @Test
    fun `an error in the middle is told, and the next episode comes from its beginning`() {
        home.playing(episode("a"))
        home.pass(600_000)
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        tv.onError("the video cannot be read")
        assertEquals(PlayEvent("a", "failed", 600_000, HALF_HOUR, "the video cannot be read"), server.events.last())
        assertEquals(listOf("failed a", "next after a"), server.calls.takeLast(2))
        assertEquals(listOf("http://192.0.2.1/a", "http://192.0.2.1/b"), player.opened)
        assertEquals(Card.UpNext("Corner Bakery"), screen.card)
    }

    @Test
    fun `a picture that stands still for 20 seconds is a failure, a shorter pause is none`() {
        home.playing(episode("a"))
        home.pass(600_000)
        player.moving = false
        home.pass(19_000)
        assertEquals("a", server.events.last().playId)
        player.moving = true
        home.pass(1_000)
        player.moving = false
        home.pass(19_000)
        assertEquals(listOf("started"), server.events.map { it.what })
        server.plays += Next.Ready(episode("b"))
        home.pass(1_500)
        assertEquals(PlayEvent("a", "failed", 601_000, HALF_HOUR, "the picture stood still"), server.events.last())
        assertEquals("http://192.0.2.1/b", player.current)
    }

    @Test
    fun `the server's setting decides how long a picture may stand still`() {
        server.settings = Settings(stallMs = 5_000)
        home.playing(episode("a"))
        player.moving = false
        home.pass(6_000)
        assertEquals("failed", server.events.last().what)
    }

    @Test
    fun `a video that never shows a picture is a failure after the same time`() {
        server.plays += Next.Ready(episode("a"))
        server.plays += Next.Ready(episode("b"))
        tv.start()
        home.pass(19_000)
        assertEquals("http://192.0.2.1/a", player.current)
        home.pass(1_500)
        assertEquals(PlayEvent("a", "failed", 0, null, "no picture came"), server.events.single())
        assertEquals("http://192.0.2.1/b", player.current)
    }

    @Test
    fun `an end long before the end is a failure, one within the last twentieth is the end`() {
        home.playing(episode("a"))
        home.pass(HALF_HOUR * 94 / 100)
        server.plays += Next.Ready(episode("b"))
        tv.onEnd()
        assertEquals(PlayEvent("a", "failed", HALF_HOUR * 94 / 100, HALF_HOUR, "the video ended too early"), server.events.last())

        home.picture()
        home.pass(5_000 + HALF_HOUR * 96 / 100)
        tv.onEnd()
        assertEquals("ended", server.events.last().what)
    }

    @Test
    fun `credits that stop short of their end are an end, not a failure`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b"))
        home.until(10_000)
        player.moving = false
        home.pass(20_500)
        assertEquals("ended", server.events.last().what)
        assertEquals("http://192.0.2.1/b", player.current)
    }

    @Test
    fun `an error in the last seconds takes the loaded episode, whichever of the two was at fault`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(10_000)
        assertEquals("http://192.0.2.1/b", player.queued)
        tv.onError("the video cannot be read")
        assertEquals("ended", server.events.last().what)
        assertEquals(Card.UpNext("Corner Bakery"), screen.card)
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals("the player starts afresh after an error", null, player.queued)
        tv.onError("the video cannot be read")
        assertEquals(PlayEvent("b", "failed", 0, null, "the video cannot be read"), server.events.last())
    }

    @Test
    fun `an end without any picture is a failure`() {
        server.plays += Next.Ready(episode("a"))
        tv.start()
        tv.onEnd()
        assertEquals(PlayEvent("a", "failed", 0, null, "no picture came"), server.events.single())
    }

    @Test
    fun `when nothing starts three times in a row the TV takes a breath instead of racing through the show`() {
        repeat(9) { server.plays += Next.Ready(episode("p$it")) }
        tv.start()
        repeat(3) { tv.onError("no") }
        assertEquals(3, server.asked.size)
        assertEquals(Card.OneMoment, screen.card)
        home.pass(15_000)
        assertEquals("http://192.0.2.1/p3", player.current)
        home.picture()
        home.pass(5_000)
        tv.onError("no")
        assertEquals("one that did start ends the row", "http://192.0.2.1/p4", player.current)
    }

    @Test
    fun `a video this TV cannot show or sound is a failure at once`() {
        server.plays += Next.Ready(episode("a"))
        server.plays += Next.Ready(episode("b"))
        tv.start()
        tv.onTracks(Tracks(emptyList(), sound = false))
        assertEquals(PlayEvent("a", "failed", 0, null, "this TV cannot play its sound"), server.events.last())
        tv.onTracks(Tracks(emptyList(), picture = false))
        assertEquals(PlayEvent("b", "failed", 0, null, "this TV cannot show its picture"), server.events.last())
    }

    @Test
    fun `away from the front nothing runs, and back again the server says what plays now`() {
        home.playing(episode("a"))
        home.pass(600_000)
        tv.stop()
        assertEquals(true, player.released)
        assertEquals("nothing is left that wakes the TV", 0, home.clock.pending)
        val asked = server.asked.size
        home.pass(3_600_000)
        assertEquals(asked, server.asked.size)

        server.plays += Next.Ready(episode("b"))
        tv.start()
        assertEquals(FakeServer.Asked(after = null, wake = true), server.asked.last())
        assertEquals(listOf("http://192.0.2.1/a", "http://192.0.2.1/b"), player.opened)
    }

    @Test
    fun `an answer from before the TV went off is dropped`() {
        server.quick = false
        server.plays += Next.Ready(episode("a"))
        server.plays += Next.Ready(episode("b"))
        tv.start()
        tv.stop()
        server.held.removeFirst()()
        assertEquals(null, player.current)
        tv.start()
        server.held.removeFirst()()
        assertEquals("http://192.0.2.1/b", player.current)
    }

    @Test
    fun `every five seconds the server hears how it stands`() {
        server.plays += Next.Preparing("Harbor Lights", retryMs = 6_000)
        server.plays += Next.Ready(episode("a"))
        tv.start()
        home.pass(5_000)
        assertEquals(Heartbeat(null, "loading", 0, null, null, emptyList()), server.beats.single())
        home.pass(1_000)
        home.picture()
        home.pass(4_000)
        assertEquals(Heartbeat("a", "playing", 4_000, HALF_HOUR, null, emptyList()), server.beats.last())
        home.pass(5_000)
        assertEquals(3, server.beats.size)
        tv.onError("the video cannot be read")
        home.pass(5_000)
        assertEquals(Heartbeat(null, "waiting", 0, null, "the video cannot be read", emptyList()), server.beats.last())
    }

    @Test
    fun `a heartbeat without an answer is not followed by another`() {
        home.playing(episode("a"))
        server.quick = false
        home.pass(60_000)
        assertEquals(1, server.held.size)
        server.quick = true
        server.held.removeFirst()()
        home.pass(5_000)
        assertEquals(2, server.beats.size)
    }

    @Test
    fun `skip, switch and reload drop what plays and what is loaded, and ask for the next one`() {
        for (what in listOf("skip", "switch", "reload")) {
            val home = Home()
            home.playing(episode("a"))
            home.server.plays += Next.Ready(episode("b"))
            home.until(18_000)
            assertEquals("http://192.0.2.1/b", home.player.queued)

            home.server.commands += Command("c1", what)
            home.server.plays += Next.Ready(episode("c"))
            home.pass(5_000)
            assertEquals("http://192.0.2.1/c", home.player.current)
            assertEquals(null, home.player.queued)
            assertEquals(FakeServer.Asked(after = "a", wake = false), home.server.asked.last())
            assertEquals("no failure and no end: the server knows what it asked for", listOf("started"), home.server.events.map { it.what })
            assertEquals("told as done", listOf("c1"), home.server.beats.last().done)
        }
    }

    @Test
    fun `a command given twice is done once`() {
        home.playing(episode("a"))
        val command = Command("c1", "skip")
        server.commands += command
        server.plays += Next.Ready(episode("b"))
        server.quick = false
        home.pass(5_000)
        server.reachable = false
        server.held.removeFirst()() // the heartbeat, with the command
        server.reachable = true
        server.held.removeFirst()() // the one that says it is done, and does not arrive
        server.quick = true
        server.held.removeFirst()() // b
        home.picture()
        home.pass(5_000)
        assertEquals(listOf("c1"), server.beats.last().done)
        server.commands += command
        home.pass(20_000)
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals(2, server.asked.size)
    }

    @Test
    fun `a command between two episodes stops the one that was about to start`() {
        server.settings = Settings(heartbeatMs = 1_000)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b"))
        home.end()
        home.picture()
        server.commands += Command("c1", "switch")
        server.plays += Next.Ready(episode("c"))
        home.pass(10_000)
        assertEquals("http://192.0.2.1/c", player.current)
        assertEquals("b never ran", false, player.moving)
        home.picture()
        assertEquals("no card's time to wait for: somebody asked for it now", true, player.moving)
        assertEquals(listOf("a", "c"), server.events.filter { it.what == "started" }.map { it.playId })
    }

    private val english = TextTrack(1, "en", "English")

    private fun picked(vararg tracks: TextTrack): Int? {
        val home = Home()
        home.server.plays += Next.Ready(episode("a"))
        home.tv.start()
        home.tv.onTracks(Tracks(tracks.toList()))
        return home.player.subtitle?.id
    }

    @Test
    fun `English for the hard of hearing comes before plain English`() {
        for (name in listOf("SDH", "English (SDH)", "English [CC]", "English - HI", "For the hearing impaired", "Closed Captions", "eng_sdh", "HoH")) {
            assertEquals(name, 2, picked(english, TextTrack(2, "en", name)))
        }
        for (name in listOf("English (Non-SDH)", "English, no SDH", "Chicago", "Accents", "without CC")) {
            assertEquals(name, 1, picked(english, TextTrack(2, "en", name)))
        }
    }

    @Test
    fun `text comes before a picture, and plain English is better than none`() {
        assertEquals(2, picked(TextTrack(1, "en", null, picture = true), TextTrack(2, "en", null)))
        assertEquals(1, picked(TextTrack(1, "en", null, picture = true)))
        assertEquals(2, picked(TextTrack(1, "en", "SDH", picture = true), TextTrack(2, "en", "SDH")))
        assertEquals("even for the hard of hearing", 2, picked(TextTrack(1, "en", "SDH", picture = true), TextTrack(2, "en", null)))
        assertEquals("among pictures too", 2, picked(TextTrack(1, "en", null, picture = true), TextTrack(2, "en", "SDH", picture = true)))
        assertEquals("the first of two equals", 1, picked(english, TextTrack(2, "en", "English")))
    }

    @Test
    fun `a forced track is only taken when there is no full one`() {
        assertEquals(2, picked(TextTrack(1, "en", null, forced = true), TextTrack(2, "en", null, picture = true)))
        assertEquals(2, picked(TextTrack(1, "en", "English (Forced)"), english.copy(id = 2)))
        assertEquals(2, picked(TextTrack(1, "en", "SDH Forced"), english.copy(id = 2)))
        assertEquals(2, picked(TextTrack(1, "en", "Signs & Songs"), english.copy(id = 2)))
        assertEquals(2, picked(TextTrack(1, "en", "Director's Commentary"), english.copy(id = 2)))
        assertEquals(1, picked(TextTrack(1, "en", "Forced", forced = true)))
    }

    @Test
    fun `no other language is ever shown, even when it passes for English`() {
        assertEquals(null, picked(TextTrack(1, "es", "SDH"), TextTrack(2, "fr", null), TextTrack(3, null, null)))
        assertEquals("a track without a language is reported as English", 2, picked(TextTrack(1, "en", "Español"), english.copy(id = 2)))
        assertEquals(null, picked(TextTrack(1, "en", "Spanish (Latin America)")))
        assertEquals(1, picked(TextTrack(1, "en-US", null)))
        assertEquals(1, picked(TextTrack(1, null, "English SDH")))
    }

    @Test
    fun `subtitles follow the server's setting at once, and each episode gets its own choice`() {
        val sdh = TextTrack(2, "en", "SDH")
        home.playing(episode("a"))
        tv.onTracks(Tracks(listOf(english, sdh)))
        assertEquals(sdh, player.subtitle)
        assertEquals(true, player.subtitleShown)

        server.settings = Settings(subtitles = false)
        home.pass(5_000)
        assertEquals(false, player.subtitleShown)
        server.settings = Settings(preferHearingImpaired = false)
        home.pass(5_000)
        assertEquals(english, player.subtitle)
        assertEquals(true, player.subtitleShown)

        server.settings = Settings()
        server.plays += Next.Ready(episode("b"))
        home.end()
        tv.onTracks(Tracks(listOf(english)))
        assertEquals(english, player.subtitle)
    }

    @Test
    fun `the server's subtitle is for a video that has none in full, under the same setting`() {
        val server = "http://192.0.2.1:1350/api/tv/subtitle/a"
        fun shown(vararg tracks: TextTrack): String {
            val home = Home()
            home.server.plays += Next.Ready(episode("a").copy(subtitle = ServerSubtitle(server, hearingImpaired = true)))
            home.tv.start()
            home.tv.onTracks(Tracks(tracks.toList()))
            val chosen = home.player.subtitle
            home.server.settings = Settings(subtitles = false)
            home.picture()
            home.pass(5_000)
            assertEquals(false, home.player.subtitleShown)
            return chosen?.url ?: "inside, ${chosen?.id}"
        }
        assertEquals(server, shown())
        assertEquals(server, shown(TextTrack(1, "es", null)))
        assertEquals("a forced one does not stand in for a full one", server, shown(TextTrack(1, "en", null, forced = true)))
        assertEquals("plain English inside is timed to this very copy", "inside, 1", shown(english))
        assertEquals("inside, 1", shown(TextTrack(1, "en", null, picture = true)))
    }
}
