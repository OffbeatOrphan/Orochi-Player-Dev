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
        assertEquals(listOf(FakeServer.Asked(after = null, wake = true, inMs = 60_000)), server.asked)
        assertEquals("http://192.0.2.1/a", player.current)
        assertEquals(Card.UpNext("Harbor Lights", null), screen.card)

        home.picture()
        assertEquals(null, screen.card)
        assertEquals(listOf(PlayEvent("a", "started", 0, HALF_HOUR)), server.events)
    }

    @Test
    fun `from one episode to the next - asked early, a break that counts down, loaded late, and it plays at zero`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(241_000)
        assertEquals(1, server.asked.size)
        home.until(240_000)
        assertEquals("the break counts too", FakeServer.Asked(after = "a", wake = false, inMs = 420_000), server.asked.last())
        home.until(100)
        assertEquals(null, screen.card)

        home.end()
        assertEquals(PlayEvent("a", "ended", HALF_HOUR, HALF_HOUR), server.events.last())
        assertEquals(Card.UpNext("Corner Bakery", 180), screen.card)
        home.pass(1_000)
        assertEquals(Card.UpNext("Corner Bakery", 179), screen.card)
        home.pass(158_000)
        assertEquals("no connection sits idle for minutes", null, player.current)
        home.pass(1_000)
        assertEquals("http://192.0.2.1/b", player.current)
        home.picture()
        home.pass(19_900)
        assertEquals("it stands on its first picture", false, player.moving)
        assertEquals(Card.UpNext("Corner Bakery", 1), screen.card)
        home.pass(100)
        assertEquals(true, player.moving)
        assertEquals(null, screen.card)
        assertEquals(PlayEvent("b", "started", 0, HALF_HOUR), server.events.last())
    }

    @Test
    fun `after the last second the card stays only while the next one is not ready, and without a countdown`() {
        server.settings = Settings(stallMs = 60_000, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.end()
        home.pass(185_000)
        assertEquals(Card.UpNext("Corner Bakery", null), screen.card)
        home.picture()
        home.pass(1)
        assertEquals(true, player.moving)
        assertEquals(null, screen.card)
    }

    @Test
    fun `with a short break the server is asked once more before this one ends, and the next one loads only then`() {
        server.settings = Settings(prepareMs = 60_000, prewarmMs = 20_000, upNextMs = 5_000, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("x", "Harbor Lights"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(60_000)
        assertEquals(65_000, server.asked.last().inMs)
        home.until(16_000)
        assertEquals(2, server.asked.size)
        home.until(100)
        assertEquals("the server may have changed its mind since", 3, server.asked.size)
        assertEquals("nothing of the next one can disturb this one", listOf("http://192.0.2.1/a"), player.opened)
        home.end()
        assertEquals(Card.UpNext("Corner Bakery", 5), screen.card)
        assertEquals("http://192.0.2.1/b", player.current)
        home.picture()
        home.pass(4_900)
        assertEquals(false, player.moving)
        home.pass(100)
        assertEquals(true, player.moving)
        assertEquals(3, server.asked.size)
    }

    @Test
    fun `without a break the next one follows at once`() {
        server.settings = Settings(upNextMs = 0, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.end()
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals(Card.UpNext("Corner Bakery", null), screen.card)
        home.picture()
        home.pass(1)
        assertEquals(true, player.moving)
    }

    @Test
    fun `the server can still change its mind during the break`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        server.plays += Next.Preparing("Harbor Lights", retryMs = 2_000)
        server.plays += Next.Ready(episode("c", "Harbor Lights"))
        home.end()
        home.pass(160_000)
        assertEquals("asked again before it is loaded", FakeServer.Asked(after = "a", wake = false, inMs = 20_000), server.asked.last())
        assertEquals("the countdown goes on", Card.UpNext("Harbor Lights", 20), screen.card)
        home.pass(2_000)
        assertEquals("http://192.0.2.1/c", player.current)
        assertEquals(listOf("http://192.0.2.1/a", "http://192.0.2.1/c"), player.opened)
    }

    @Test
    fun `when the server is away at the end of the break, the episode it named earlier plays`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(1_000)
        server.reachable = false
        home.end()
        home.pass(160_000)
        assertEquals("http://192.0.2.1/b", player.current)
        home.picture()
        home.pass(20_000)
        assertEquals(true, player.moving)
    }

    @Test
    fun `an episode that turns out broken is replaced behind the card`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.end()
        home.pass(161_000)
        server.plays += Next.Ready(episode("c", "Harbor Lights"))
        tv.onError("the video cannot be read")
        assertEquals(PlayEvent("b", "failed", 0, null, "the video cannot be read"), server.events.last())
        assertEquals(FakeServer.Asked(after = "b", wake = false, inMs = 19_000), server.asked.last())
        assertEquals("http://192.0.2.1/c", player.current)
        assertEquals(Card.UpNext("Harbor Lights", 19), screen.card)
        home.picture()
        home.pass(19_000)
        assertEquals(PlayEvent("c", "started", 0, HALF_HOUR), server.events.last())
    }

    @Test
    fun `while the server prepares the next one it hears each time how long until it would start`() {
        home.playing(episode("a"))
        repeat(2) { server.plays += Next.Preparing("Corner Bakery", retryMs = 5_000) }
        server.plays += Next.Ready(episode("b"))
        home.until(200_000)
        assertEquals(listOf(420_000L, 415_000L, 410_000L), server.asked.drop(1).map { it.inMs })
    }

    @Test
    fun `an episode that fails has no break after it, even when the next one is known`() {
        home.playing(episode("a"), durationMs = 600_000)
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(200_000)
        tv.onError("the video cannot be read")
        assertEquals("failed", server.events.last().what)
        assertEquals("http://192.0.2.1/b", player.current)
        assertEquals(Card.UpNext("Corner Bakery", null), screen.card)
        home.picture()
        home.pass(1)
        assertEquals(PlayEvent("b", "started", 0, HALF_HOUR), server.events.last())
    }

    @Test
    fun `while the next episode is being prepared its show is named, and the server is asked again`() {
        server.plays += Next.Preparing("Harbor Lights", retryMs = 2_000)
        server.plays += Next.Ready(episode("a"))
        tv.start()
        assertEquals(Card.UpNext("Harbor Lights", null), screen.card)
        assertEquals(null, player.current)
        home.pass(1_900)
        assertEquals(1, server.asked.size)
        home.pass(100)
        assertEquals("http://192.0.2.1/a", player.current)
        assertEquals("the wake was heard the first time", listOf(true, false), server.asked.map { it.wake })
    }

    @Test
    fun `an episode that ends before the next one is ready names that show and asks again at once`() {
        server.settings = Settings(upNextMs = 0, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Preparing("Corner Bakery", retryMs = 250_000)
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.end()
        assertEquals(Card.UpNext("Corner Bakery", null), screen.card)
        assertEquals("not only when the retry is due", "http://192.0.2.1/b", player.current)
        home.picture()
        home.pass(300_000)
        assertEquals("the old retry is off", 3, server.asked.size)
    }

    @Test
    fun `no server, no answer - One moment, every 15 seconds again, and it goes on by itself`() {
        server.reachable = false
        tv.start()
        assertEquals(Card.OneMoment(), screen.card)
        home.pass(14_900)
        assertEquals(1, server.asked.size)
        home.pass(100)
        assertEquals(2, server.asked.size)
        home.pass(150_000)
        assertEquals(12, server.asked.size)
        assertEquals(Card.OneMoment(), screen.card)

        server.reachable = true
        server.plays += Next.Waiting(retryMs = 15_000)
        server.plays += Next.Ready(episode("a"))
        home.pass(15_000)
        assertEquals("still the first call the server hears after the wake", true, server.asked.last().wake)
        assertEquals(Card.OneMoment(), screen.card)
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
        assertEquals(Card.OneMoment(), screen.card)

        server.reachable = true
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.pass(15_000)
        assertEquals("the break goes on where it stands", Card.UpNext("Corner Bakery", 165), screen.card)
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
        assertEquals(Card.UpNext("Corner Bakery", null), screen.card)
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
        server.settings = Settings(stallMs = 5_000, welcomeMs = 0)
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
        home.pass(HALF_HOUR * 96 / 100 + 1)
        tv.onEnd()
        assertEquals("ended", server.events.last().what)
    }

    @Test
    fun `credits that stop short of their end are an end, not a failure`() {
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(10_000)
        player.moving = false
        home.pass(20_500)
        assertEquals("ended", server.events.last().what)
        assertEquals(Card.UpNext("Corner Bakery", 180), screen.card)
    }

    @Test
    fun `an error in the last seconds is an end, and the next one plays`() {
        server.settings = Settings(upNextMs = 0, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(10_000)
        tv.onError("the video cannot be read")
        assertEquals("ended", server.events.last().what)
        assertEquals(Card.UpNext("Corner Bakery", null), screen.card)
        assertEquals("http://192.0.2.1/b", player.current)
        tv.onError("the video cannot be read")
        assertEquals(PlayEvent("b", "failed", 0, null, "the video cannot be read"), server.events.last())
    }

    @Test
    fun `after one that broke off, the server is asked again, even when the next one was sure already`() {
        server.settings = Settings(upNextMs = 0, welcomeMs = 0)
        home.playing(episode("a"), durationMs = 100_000)
        repeat(2) { server.plays += Next.Ready(episode("b")) }
        home.until(10_000)
        assertEquals(3, server.asked.size)
        server.plays += Next.Ready(episode("c", "Corner Bakery"))
        tv.onEnd()
        assertEquals(listOf("failed a", "next after a"), server.calls.takeLast(2))
        assertEquals("it may be the backup show's turn now", listOf("http://192.0.2.1/a", "http://192.0.2.1/c"), player.opened)
    }

    @Test
    fun `a break made longer in the last seconds is kept`() {
        server.settings = Settings(upNextMs = 0, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.until(12_000)
        server.settings = Settings(upNextMs = 60_000, welcomeMs = 0)
        home.until(100)
        home.end()
        assertEquals(Card.UpNext("Corner Bakery", 60), screen.card)
        assertEquals(null, player.current)
        home.pass(40_000)
        assertEquals("http://192.0.2.1/b", player.current)
        home.picture()
        home.pass(20_000)
        assertEquals(true, player.moving)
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
        assertEquals(Card.OneMoment(), screen.card)
        home.pass(15_000)
        assertEquals("http://192.0.2.1/p3", player.current)
        home.picture()
        home.pass(1)
        tv.onError("no")
        assertEquals("one that did start ends the row", "http://192.0.2.1/p4", player.current)
    }

    @Test
    fun `a video this TV cannot show or sound is a failure at once`() {
        for (id in listOf("a", "b", "c")) server.plays += Next.Ready(episode(id))
        tv.start()
        tv.onTracks(Tracks(emptyList(), listOf(SoundTrack(1, "en", null, "DTS-HD", playable = false)), PictureTrack("H.264")))
        assertEquals(PlayEvent("a", "failed", 0, null, "this TV cannot play its sound (DTS-HD)"), server.events.last())
        tv.onTracks(Tracks(emptyList(), listOf(SoundTrack(1, "en", null, "AAC")), PictureTrack("AV1", playable = false)))
        assertEquals(PlayEvent("b", "failed", 0, null, "this TV cannot show its picture (AV1)"), server.events.last())
        tv.onTracks(Tracks(emptyList(), emptyList(), PictureTrack("H.264")))
        assertEquals("it has no sound", server.events.last().reason)
        server.plays += Next.Ready(episode("d"))
        home.pass(15_000)
        tv.onTracks(Tracks(emptyList(), listOf(SoundTrack(1, "en", null, "AAC")), null))
        assertEquals("it has no picture", server.events.last().reason)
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
        assertEquals(FakeServer.Asked(after = null, wake = true, inMs = 0), server.asked.last())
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
    fun `in the break the server hears that it is one`() {
        server.settings = Settings(stallMs = 60_000, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b"))
        home.end()
        home.pass(5_000)
        assertEquals(Heartbeat(null, "upNext", 0, null, null, emptyList()), server.beats.last())
        home.pass(165_000)
        assertEquals(Heartbeat("b", "upNext", 0, null, null, emptyList()), server.beats.last())
        home.pass(15_000)
        assertEquals("not ready at zero", "loading", server.beats.last().state)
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
            home.server.settings = Settings(upNextMs = 0, welcomeMs = 0)
            home.server.plays += Next.Ready(episode("b"))
            home.until(18_000)

            home.server.commands += Command("c1", what)
            home.server.plays += Next.Ready(episode("c"))
            home.pass(5_000)
            assertEquals(listOf("http://192.0.2.1/a", "http://192.0.2.1/c"), home.player.opened)
            assertEquals(FakeServer.Asked(after = "a", wake = false), home.server.asked.last())
            assertEquals("no failure and no end: the server knows what it asked for", listOf("started"), home.server.events.map { it.what })
            assertEquals("told as done", listOf("c1"), home.server.beats.last().done)
            assertEquals("loading", home.server.beats.last().state)
        }
    }

    @Test
    fun `skip-break shows the Up Next countdown before playing the next episode`() {
        val home = Home()
        home.playing(episode("a"))
        home.server.settings = Settings(upNextMs = 60_000, prewarmMs = 20_000, welcomeMs = 0)
        home.server.commands += Command("c1", "skip-break")
        home.server.plays += Next.Ready(episode("b"))
        home.pass(5_000)
        assertEquals("upNext", home.server.beats.last().state)
        val card = home.screen.card as Card.UpNext
        assertEquals("The Lamp Makers", card.show)
        assertEquals(60, card.seconds)
        assertEquals(listOf("http://192.0.2.1/a"), home.player.opened)
        home.pass(60_000)
        assertEquals(listOf("http://192.0.2.1/a", "http://192.0.2.1/b"), home.player.opened)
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
        server.settings = Settings(heartbeatMs = 1_000, welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b"))
        home.end()
        home.pass(170_000)
        home.picture()
        server.commands += Command("c1", "switch")
        server.plays += Next.Ready(episode("c"))
        home.pass(10_000)
        assertEquals("http://192.0.2.1/c", player.current)
        assertEquals("b never ran", false, player.moving)
        assertEquals("somebody asked for it now, so there is no countdown", null, (screen.card as Card.UpNext).seconds)
        home.picture()
        home.pass(1)
        assertEquals("nor a wait", true, player.moving)
        assertEquals(listOf("a", "c"), server.events.filter { it.what == "started" }.map { it.playId })
    }

    private val english = TextTrack(1, "en", "English")

    private fun picked(vararg tracks: TextTrack): Int? {
        val home = Home()
        home.server.plays += Next.Ready(episode("a"))
        home.tv.start()
        home.tv.onTracks(video(tracks.toList()))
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
        assertEquals("the foreign lines are better than nothing", 1, picked(TextTrack(1, "en", "Forced", forced = true)))
        assertEquals(1, picked(TextTrack(1, "en", "English (Foreign Parts Only)")))
    }

    @Test
    fun `commentary, signs, songs and karaoke are never shown, not even when there is nothing else`() {
        for (name in listOf("Director's Commentary", "Commentaries", "SDH Commentary", "Signs & Songs", "English Signs (Forced)", "Song Lyrics", "Karaoke")) {
            assertEquals(name, null, picked(TextTrack(1, "en", name)))
            assertEquals(name, null, picked(TextTrack(1, "en", name, forced = true)))
        }
        assertEquals("sounds and songs belong to a track for the deaf", 1, picked(TextTrack(1, "en", "English SDH, with song lyrics")))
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
        tv.onTracks(video(listOf(english, sdh)))
        assertEquals(sdh, player.subtitle)
        assertEquals(true, player.subtitleShown)

        server.settings = Settings(subtitles = false, welcomeMs = 0)
        home.pass(5_000)
        assertEquals(false, player.subtitleShown)
        server.settings = Settings(preferHearingImpaired = false, welcomeMs = 0)
        home.pass(5_000)
        assertEquals(english, player.subtitle)
        assertEquals(true, player.subtitleShown)

        server.settings = Settings(welcomeMs = 0)
        server.plays += Next.Ready(episode("b"))
        home.end()
        home.pass(160_000)
        tv.onTracks(video(listOf(english)))
        assertEquals(english, player.subtitle)
    }

    @Test
    fun `the server's subtitle is for a video that has none in full, under the same setting`() {
        val server = "http://192.0.2.1:1350/api/tv/subtitle/a"
        fun shown(vararg tracks: TextTrack): String {
            val home = Home()
            home.server.plays += Next.Ready(episode("a").copy(subtitle = ServerSubtitle(server, hearingImpaired = true)))
            home.tv.start()
            home.tv.onTracks(video(tracks.toList()))
            val chosen = home.player.subtitle
            home.server.settings = Settings(subtitles = false, welcomeMs = 0)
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

    @Test
    fun `an episode that is over takes its subtitles with it`() {
        val subtitle = ServerSubtitle("http://192.0.2.1:1350/api/tv/subtitle/a", hearingImpaired = true)
        fun afterwards(over: (Home) -> Unit): TextTrack? {
            val home = Home()
            home.playing(episode("a").copy(subtitle = subtitle))
            home.tv.onTracks(video())
            assertEquals(subtitle.url, home.player.subtitle?.url)
            home.server.plays += Next.Preparing("Corner Bakery", retryMs = 60_000)
            over(home)
            home.server.settings = Settings(greeting = "Good afternoon!", welcomeMs = 0)
            home.pass(5_000)
            return home.player.subtitle
        }
        assertEquals("in the break", null, afterwards { it.end() })
        assertEquals("after a button of the page", null, afterwards {
            it.server.commands += Command("c1", "skip")
            it.pass(5_000)
        })
    }

    private val signed = Settings(greeting = "Good morning, Josephine!", signature = "Love, the family")

    @Test
    fun `turned on, the TV greets and counts down while the episode gets ready`() {
        server.settings = signed
        server.quick = false
        server.plays += Next.Preparing("Harbor Lights", retryMs = 2_000)
        server.plays += Next.Ready(episode("a", "Harbor Lights"))
        tv.start()
        assertEquals("no words before there is something to say", Card.Calm, screen.card)
        server.quick = true
        server.held.removeFirst()()
        assertEquals(Card.UpNext("Harbor Lights", 60, "Good morning, Josephine!", "Love, the family"), screen.card)
        home.pass(39_000)
        assertEquals(null, player.current)
        home.pass(1_000)
        assertEquals("http://192.0.2.1/a", player.current)
        home.picture()
        home.pass(19_900)
        assertEquals(Card.UpNext("Harbor Lights", 1, "Good morning, Josephine!", "Love, the family"), screen.card)
        home.pass(100)
        assertEquals(true, player.moving)
        assertEquals(null, screen.card)
        assertEquals(1, server.asked.count { it.wake })
    }

    @Test
    fun `between episodes the card is signed, and greets no more`() {
        server.settings = signed.copy(welcomeMs = 0)
        home.playing(episode("a"))
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        home.end()
        assertEquals(Card.UpNext("Corner Bakery", 180, null, "Love, the family"), screen.card)
    }

    @Test
    fun `the greeting waits for the server and for an episode, and its countdown begins with them`() {
        server.settings = signed
        server.reachable = false
        tv.start()
        assertEquals(Card.OneMoment(), screen.card)
        server.reachable = true
        server.plays += Next.Waiting(retryMs = 15_000)
        server.plays += Next.Ready(episode("a", "Harbor Lights"))
        home.pass(15_000)
        assertEquals(Card.OneMoment("Love, the family"), screen.card)
        home.pass(15_000)
        assertEquals(Card.UpNext("Harbor Lights", 60, "Good morning, Josephine!", "Love, the family"), screen.card)
    }

    @Test
    fun `a server that says nothing at all gets One moment after a moment`() {
        server.quick = false
        tv.start()
        assertEquals(Card.Calm, screen.card)
        home.pass(2_000)
        assertEquals(Card.OneMoment(), screen.card)
    }

    @Test
    fun `an episode broken behind the greeting is replaced there, and a skip ends the greeting`() {
        server.settings = signed
        server.plays += Next.Ready(episode("a"))
        tv.start()
        home.pass(41_000)
        server.plays += Next.Ready(episode("b", "Corner Bakery"))
        tv.onError("no")
        assertEquals(Card.UpNext("Corner Bakery", 19, "Good morning, Josephine!", "Love, the family"), screen.card)

        server.commands += Command("c1", "skip")
        server.plays += Next.Ready(episode("c", "Harbor Lights"))
        home.pass(5_000)
        assertEquals("http://192.0.2.1/c", player.current)
        assertEquals(Card.UpNext("Harbor Lights", null, null, "Love, the family"), screen.card)
    }

    private fun heard(vararg tracks: SoundTrack): Int? {
        val home = Home()
        home.server.plays += Next.Ready(episode("a"))
        home.tv.start()
        home.tv.onTracks(video(sound = tracks.toList()))
        return home.player.sound?.id
    }

    private fun sound(id: Int, language: String?, label: String? = null) = SoundTrack(id, language, label, "AAC")

    @Test
    fun `English sound comes first, wherever it stands and whatever calls itself the standard`() {
        assertEquals(2, heard(sound(1, "tr").copy(standard = true), sound(2, "en")))
        assertEquals("the name goes before the mark", 2, heard(sound(1, "en", "Türkçe"), sound(2, null, "English 5.1")))
        assertEquals("of several, the standard one", 2, heard(sound(1, "en"), sound(2, "en").copy(standard = true)))
        assertEquals("of equals, the first", 1, heard(sound(1, "en", "Stereo"), sound(2, "en", "Surround")))
    }

    @Test
    fun `no commentary and no audio description while there is a normal track`() {
        for (name in listOf("Commentary", "Director's commentary", "Audio Description", "English (Descriptive)", "English DVS", "AD")) {
            assertEquals(name, 2, heard(sound(1, "en", name).copy(standard = true), sound(2, "en", "English")))
        }
        assertEquals(2, heard(sound(1, "en").copy(aside = true), sound(2, "en")))
        assertEquals("one without a language is better than somebody talking about the film", 2, heard(sound(1, "en", "Commentary"), sound(2, null)))
        assertEquals("better than silence", 1, heard(sound(1, "en", "Commentary")))
    }

    @Test
    fun `sound without a language is fine when there is nothing better, and any sound is better than silence`() {
        assertEquals(2, heard(sound(1, "tr"), sound(2, null)))
        assertEquals(2, heard(sound(1, null), sound(2, "en")))
        assertEquals(1, heard(sound(1, "tr"), sound(2, "en", "Commentary")))
        assertEquals("one this TV cannot play is silence", 2, heard(sound(1, "en").copy(playable = false), sound(2, "tr")))
    }

    @Test
    fun `subtitles as real copies name them`() {
        for (name in listOf("English [CC]", "CC", "English (SDH)", "English Text SDH")) {
            assertEquals(name, 2, picked(TextTrack(1, "en", null), TextTrack(2, "en", name)))
            assertEquals(name, 2, picked(TextTrack(1, "en", "English subtitles"), TextTrack(2, "en", name)))
        }
        assertEquals("text first", 1, picked(TextTrack(1, "en", "English subtitles"), TextTrack(2, "en", "English PGS SDH", picture = true)))
        assertEquals(2, picked(TextTrack(1, "en", "English PGS", picture = true), TextTrack(2, "en", "English PGS SDH", picture = true)))
    }
}
