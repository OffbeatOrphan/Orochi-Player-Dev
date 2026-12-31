package gramtv.tv

private const val TICK_MS = 500L

/** What is left after this part of an episode is the credits. Missing them is an end; missing more is a failure. */
private const val COMPLETE = 0.95

/** The server's subtitle is no track of the video. */
private const val SERVER = -1

/** So many episodes in a row without any picture, and the TV waits before it asks for the next one. */
private const val MISSES = 3

/**
 * What plays, what covers the picture, and what the schedule server hears. Every rule of the app is here; the player, the server, the
 * screen and the clock around it do as they are told. All calls come on one thread.
 */
class Controller(
    private val player: Player,
    private val server: Server,
    private val screen: Screen,
    private val clock: Clock,
) : Player.Listener {

    private var settings = Settings()

    /** In front of the viewer. Behind it nothing runs. */
    private var front = false

    private var current: Play? = null

    /** The last episode that was started, playing or not. */
    private var last: String? = null

    /** Every subtitle the current episode has, the server's among them. */
    private var text = emptyList<TextTrack>()
    private var covering: Card? = null

    /** The current episode stands ready on its first picture, behind the card. */
    private var ready = false

    /** The current episode plays. */
    private var showing = false

    /** Until then the card between two episodes stays, so that it can be read. */
    private var cardUntil = 0L

    /** Where its picture was last seen, and when it got there. */
    private var position = 0L
    private var movedAt = 0L

    private var misses = 0

    /** The episode after the current one, and whether the player loads it already. */
    private var prepared: Play? = null
    private var queued = false

    /** The show the server is preparing. */
    private var preparing: String? = null

    /** The app came to the front, and the server has not heard it yet. */
    private var wake = false

    /** Counts the questions, so that an answer to an older one is dropped. */
    private var question = 0
    private var asked = false
    private var retry = {}
    private var ticking = {}
    private var beating = {}
    private var beatOpen = false
    private var card = {}

    /** The last failure, until something plays again. */
    private var error: String? = null

    /** The page's buttons: those already pressed here, and those the server does not know of yet. */
    private val obeyed = mutableSetOf<String>()
    private val done = mutableSetOf<String>()

    private val untold = ArrayDeque<PlayEvent>()

    /** The app came to the front. */
    fun start() {
        if (front) return
        front = true
        wake = true
        last = null
        cover(Card.OneMoment)
        ask(after = null)
        tick()
        beating = clock.after(settings.heartbeatMs, ::beat)
    }

    /** The app left the front: nothing runs on, and nothing is kept. Coming back asks what plays then. */
    fun stop() {
        front = false
        question++
        beating()
        retry()
        ticking()
        card()
        current = null
        cardUntil = 0
        forgetNext()
        misses = 0
        player.release()
    }

    private fun cover(card: Card?) {
        covering = card
        screen.show(card)
    }

    private fun tick() {
        ticking = clock.after(TICK_MS, ::tick)
        if (current == null) return
        if (player.positionMs != position) {
            position = player.positionMs
            movedAt = clock.now()
        }
        val left = left()
        val next = prepared
        if (!ready && clock.now() - movedAt >= settings.stallMs) {
            over(if (showing) "the picture stood still" else "no picture came")
        } else if (showing && left != null) {
            if (!asked && left <= settings.prepareMs) ask(current?.id)
            if (next != null && !queued && left <= settings.prewarmMs) {
                queued = true
                player.queue(next.url)
            }
        }
    }

    private fun left() = player.durationMs?.minus(player.positionMs)

    /** What plays once [after] is over, or now. The answer opens it, or queues it while another one still plays. */
    private fun ask(after: String?) {
        val mine = ++question
        asked = true
        retry()
        fun again(ms: Long) {
            retry = clock.after(ms) { ask(after) }
        }
        fun away(ms: Long) {
            preparing = null
            if (current == null) cover(Card.OneMoment)
            again(ms)
        }
        tellAll { reached ->
            if (mine != question) return@tellAll
            if (!reached) return@tellAll away(settings.retryMs)
            server.next(after, if (showing) left() ?: 0 else 0, wake) { answer ->
                if (mine != question) return@next
                if (answer !is Answer.Given) return@next away(settings.retryMs)
                wake = false
                heard(answer.settings)
                when (val next = answer.value) {
                    is Next.Ready -> {
                        preparing = null
                        if (current == null) open(next.play) else prepared = next.play
                    }
                    is Next.Preparing -> {
                        preparing = next.show
                        if (current == null) cover(Card.UpNext(next.show))
                        again(next.retryMs)
                    }
                    is Next.Waiting -> away(next.retryMs)
                }
            }
        }
    }

    private fun heard(news: Settings?) {
        if (news == null || news == settings) return
        settings = news
        if (text.isNotEmpty()) subtitle()
    }

    private fun subtitle() = player.subtitles(Subtitles.pick(text, settings), settings.subtitles)

    private fun beat() {
        beating()
        beating = clock.after(settings.heartbeatMs, ::beat)
        if (!beatOpen) beat {}
    }

    /** Tells the server how it stands, and does what the page's buttons ask for. */
    private fun beat(then: () -> Unit) {
        val state = if (current != null && showing) "playing" else if (covering is Card.UpNext) "loading" else "waiting"
        val playing = current != null
        val telling = done.toList()
        beatOpen = true
        server.heartbeat(
            Heartbeat(current?.id, state, if (playing) player.positionMs else 0, if (playing) player.durationMs else null, error, telling),
        ) { answer ->
            beatOpen = false
            if (answer is Answer.Given) {
                done -= telling.toSet()
                heard(answer.settings)
                if (front) obey(answer.value)
                if (untold.isNotEmpty()) tellAll {}
            }
            then()
        }
    }

    /** Skip, switch and reload are the same here: drop everything, and ask the server, which knows what each of them means. */
    private fun obey(commands: List<Command>) {
        val fresh = commands.filter { obeyed.add(it.id) }
        if (fresh.isEmpty()) return
        done += fresh.map { it.id }
        question++
        retry()
        card()
        current = null
        cardUntil = 0
        forgetNext()
        misses = 0
        player.stop()
        cover(Card.OneMoment)
        val mine = question
        beat { if (mine == question) ask(last) }
    }

    private fun open(play: Play) {
        begin(play)
        player.open(play.url)
    }

    private fun begin(play: Play) {
        current = play
        last = play.id
        forgetNext()
        ready = false
        showing = false
        text = emptyList()
        asked = false
        position = 0
        movedAt = clock.now()
        cover(Card.UpNext(play.show))
    }

    private fun forgetNext() {
        prepared = null
        preparing = null
        queued = false
    }

    override fun onReady() {
        if (current == null || showing) return
        ready = true
        card()
        card = clock.after(maxOf(cardUntil - clock.now(), 0), ::run)
    }

    /** The card goes, and in the same moment the episode begins. */
    private fun run() {
        val play = current ?: return
        ready = false
        showing = true
        misses = 0
        error = null
        movedAt = clock.now()
        player.run()
        cover(null)
        tell(play, "started")
    }

    override fun onTracks(tracks: Tracks) {
        if (!tracks.picture) return over("this TV cannot show its picture")
        if (!tracks.sound) return over("this TV cannot play its sound")
        text = tracks.text + listOfNotNull(current?.subtitle?.let { TextTrack(SERVER, settings.language, if (it.hearingImpaired) "SDH" else null, url = it.url) })
        subtitle()
    }

    override fun onEnd() = over(trouble = null)

    override fun onError(reason: String) = over(reason)

    /** The current episode is over, because its video ran out or because of [trouble], and the next one's turn has come. */
    private fun over(trouble: String?) {
        val play = current ?: return
        val length = player.durationMs
        val ranOut = trouble == null
        val complete = showing && if (length == null) ranOut else player.positionMs >= length * COMPLETE
        if (complete) {
            tell(play, "ended")
        } else {
            if (!showing) misses++
            error = trouble ?: if (showing) "the video ended too early" else "no picture came"
            tell(play, "failed", error)
        }
        current = null
        showing = false
        ready = false
        card()
        cardUntil = clock.now() + settings.upNextMs

        val next = prepared
        when {
            next != null && ranOut && queued -> {
                begin(next)
                player.openQueued()
            }
            next != null -> open(next)
            else -> {
                player.stop()
                cover(preparing?.let { Card.UpNext(it) } ?: Card.OneMoment)
                if (misses < MISSES) return ask(play.id)
                cover(Card.OneMoment)
                question++
                retry()
                retry = clock.after(settings.retryMs) { ask(play.id) }
            }
        }
    }

    private fun tell(play: Play, what: String, reason: String? = null) {
        untold += PlayEvent(play.id, what, player.positionMs, player.durationMs, reason)
        tellAll {}
    }

    private val told = mutableListOf<(Boolean) -> Unit>()

    /** Brings the server every event it has not heard yet, in order. [then] hears whether it could be reached. */
    private fun tellAll(then: (reached: Boolean) -> Unit) {
        told += then
        if (told.size == 1) tellNext()
    }

    private fun tellNext() {
        val event = untold.firstOrNull() ?: return toldAll(true)
        server.event(event) { answer ->
            if (answer is Answer.Unreachable) return@event toldAll(false)
            untold.removeFirst()
            tellNext()
        }
    }

    private fun toldAll(reached: Boolean) {
        val waiting = told.toList()
        told.clear()
        waiting.forEach { it(reached) }
    }
}
