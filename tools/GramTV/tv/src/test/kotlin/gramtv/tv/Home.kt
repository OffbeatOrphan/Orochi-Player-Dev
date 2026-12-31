package gramtv.tv

/** A home for the controller: a clock the test turns, a player that plays what the test says, a server that answers what it says. */
class Home {
    val clock = FakeClock()
    val player = FakePlayer()
    val server = FakeServer()
    val screen = FakeScreen()
    val tv = Controller(player, server, screen, clock)

    init { player.listener = tv }

    /** Lets time pass. The picture moves with it while the player plays. */
    fun pass(ms: Long) {
        var left = ms
        while (left > 0) {
            val step = minOf(left, 100)
            if (player.moving) player.positionMs += step
            clock.turn(step)
            left -= step
        }
    }

    /** The app comes to the front and plays its first episode, [durationMs] long. */
    fun playing(play: Play = episode("a"), durationMs: Long = HALF_HOUR) {
        server.plays += Next.Ready(play)
        tv.start()
        picture(durationMs)
    }

    /** The player has the first picture up and could go on from it. */
    fun picture(durationMs: Long? = HALF_HOUR) {
        player.durationMs = durationMs
        tv.onReady()
    }

    /** The picture runs on until [ms] are left. */
    fun until(ms: Long) = pass(player.durationMs!! - ms - player.positionMs)

    fun end() {
        until(0)
        player.moving = false
        tv.onEnd()
    }
}

const val HALF_HOUR = 1_800_000L

fun episode(id: String, show: String = "Harbor Lights") = Play(id, show, "http://192.0.2.1/$id")

/** A video with these subtitles, whose picture and sound are what they should be. */
fun video(text: List<TextTrack> = emptyList(), sound: List<SoundTrack> = listOf(SoundTrack(9, "en", null, "AAC"))) =
    Tracks(text, sound, PictureTrack("H.264"))

class FakeScreen : Screen {
    var card: Card? = null
    override fun show(card: Card?) { this.card = card }

    var menu: Choice? = null
    override fun menu(marked: Choice?) { menu = marked }

    /** How often Android's settings were opened, and whether this TV has any. */
    var settings = 0
    var hasSettings = true
    override fun openSettings() = hasSettings.also { if (it) settings++ }
}

class FakeClock : Clock {
    private class Alarm(val at: Long, val then: () -> Unit)
    private var now = 1_000_000L
    private val alarms = mutableListOf<Alarm>()

    override fun now() = now

    override fun after(ms: Long, then: () -> Unit): () -> Unit {
        val alarm = Alarm(now + ms, then)
        alarms += alarm
        return { alarms -= alarm }
    }

    fun turn(ms: Long) {
        val end = now + ms
        while (true) {
            val next = alarms.filter { it.at <= end }.minByOrNull { it.at } ?: break
            alarms -= next
            now = maxOf(now, next.at)
            next.then()
        }
        now = end
    }

    val pending get() = alarms.size
}

class FakePlayer : Player {
    lateinit var listener: Player.Listener
    var moving = false
    override var positionMs = 0L
    override var durationMs: Long? = null

    /** What plays, and what is loaded behind it. */
    var current: String? = null
    var queued: String? = null
    var released = false
    var sound: SoundTrack? = null
    var subtitle: TextTrack? = null
    var subtitleShown = false

    /** Every address that was opened, in order. All at 0:00: the player can do nothing else. */
    val opened = mutableListOf<String>()

    private fun begin(url: String?) {
        current = url
        positionMs = 0
        durationMs = null
        moving = false
        if (url != null) opened += url
    }

    override fun open(url: String) { queued = null; released = false; begin(url) }
    override fun queue(url: String) { check(current != null && queued == null); queued = url }
    override fun openQueued() { val next = checkNotNull(queued); queued = null; begin(next) }
    override fun run() { checkNotNull(current); moving = true }
    override fun pause() { moving = false }
    override fun sound(track: SoundTrack) { sound = track }
    override fun subtitles(track: TextTrack?, shown: Boolean) { subtitle = track; subtitleShown = shown }
    override fun stop() { queued = null; begin(null) }
    override fun release() { stop(); released = true }
}

class FakeServer : Server {
    data class Asked(val after: String?, val wake: Boolean, val inMs: Long = 0)

    var reachable = true

    /** The answers still to come, in order. With none left the same question gets the same Play again, and any other one `waiting`. */
    val plays = ArrayDeque<Next>()
    private var given: Pair<String?, Next.Ready>? = null
    /** No welcome, unless a test asks for one: everything else begins at once. */
    var settings = Settings(welcomeMs = 0)
    val commands = mutableListOf<Command>()

    /** False: answers wait in [held] until the test hands them over. */
    var quick = true
    val held = ArrayDeque<() -> Unit>()

    val asked = mutableListOf<Asked>()
    val events = mutableListOf<PlayEvent>()
    val beats = mutableListOf<Heartbeat>()

    /** Every call that arrived, in order. */
    val calls = mutableListOf<String>()

    private fun <T> answer(to: (Answer<T>) -> Unit, given: () -> T) {
        val answer = if (reachable) Answer.Given(given(), settings) else Answer.Unreachable
        if (quick) to(answer) else held += { to(answer) }
    }

    override fun next(after: String?, inMs: Long, wake: Boolean, answer: (Answer<Next>) -> Unit) {
        asked += Asked(after, wake, inMs)
        if (reachable) calls += "next after $after"
        answer(answer) {
            val next = plays.removeFirstOrNull() ?: given?.takeIf { it.first == after }?.second ?: Next.Waiting(settings.retryMs)
            if (next is Next.Ready) given = after to next
            next
        }
    }

    override fun event(event: PlayEvent, answer: (Answer<Unit>) -> Unit) {
        if (reachable) { events += event; calls += "${event.what} ${event.playId}" }
        answer(answer) {}
    }

    override fun heartbeat(beat: Heartbeat, answer: (Answer<List<Command>>) -> Unit) {
        if (reachable) { beats += beat; commands.removeAll { it.id in beat.done } }
        answer(answer) { commands.toList() }
    }
}
