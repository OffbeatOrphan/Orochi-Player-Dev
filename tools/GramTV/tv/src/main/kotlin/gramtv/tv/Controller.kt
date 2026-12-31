package gramtv.tv

private const val TICK_MS = 500L

/** What is left after this part of an episode is the credits. Missing them is an end; missing more is a failure. */
private const val COMPLETE = 0.95

/** So many episodes in a row without any picture, and the TV waits before it asks for the next one. */
private const val MISSES = 3

/** An answer usually comes sooner than this. Until then the card says nothing, rather than words that go in a blink. */
private const val CALM_MS = 1_500L

/** The server's subtitle is no track of the video. */
private const val SERVER = -1

/** Bounds in-memory history if a server sends many commands or stays unreachable. */
private const val MAX_MEMORY = 256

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

    // The episode in the player.

    private var current: Play? = null

    /** It stands on its first picture, behind the card. */
    private var ready = false

    /** It plays. */
    private var showing = false

    /** Where its picture was last seen, and when it got there. */
    private var position = 0L
    private var movedAt = 0L

    /** Every subtitle it has, the server's among them. */
    private var text = emptyList<TextTrack>()

    // The one after it.

    /** What the server named, and whether it said so again just before its turn. */
    private var next: Play? = null
    private var sure = false

    /** The show the server is still preparing. */
    private var preparing: String? = null

    /** Turned on, and no episode has played yet. */
    private var welcome = false

    /** The greeting is on the card, and its countdown runs. */
    private var greeting = false

    /** When the break is over and the next episode plays. In the past when there is no break. */
    private var zero = 0L

    // What was said to the server, and what was not yet.

    /** The last episode that was in the player. */
    private var last: String? = null

    /** The app came to the front, and the server has not heard it yet. */
    private var wake = false

    /** Counts the questions, so that an answer to an older one is dropped. */
    private var question = 0
    private var asking = false
    private val untold = ArrayDeque<PlayEvent>()

    /** The page's buttons: those already pressed here since the TV was turned on, and those the server does not know of yet. */
    private val obeyed = LinkedHashSet<String>()
    private val done = LinkedHashSet<String>()

    private var misses = 0

    /** The last failure, until something plays again. */
    private var error: String? = null

    /** What the clock will do. Calling one calls it off. */
    private var retry = {}
    private var ticking = {}
    private var beating = {}
    private var running = {}

    private var calmUntil = 0L
    private var beatOpen = false
    private var card: Card? = null

    private val menu = Menu(clock, screen, opened = ::hold, chosen = ::chosen)

    /** The menu is open, or Android's settings are: the episode waits, and none begins. */
    private var held = false

    /** The app came to the front. */
    fun start() {
        if (front) return
        front = true
        wake = true
        welcome = true
        last = null
        calmUntil = clock.now() + CALM_MS
        ask()
        tick()
        beating = clock.after(settings.heartbeatMs, ::beat)
    }

    /** The app left the front: nothing runs on, and nothing is kept. Coming back asks what plays then. */
    fun stop() {
        front = false
        ticking()
        beating()
        menu.close()
        held = false
        obeyed.clear()
        drop()
        player.release()
    }

    /** A button of the remote. [again]: it is still held. True: it is dealt with, and nobody else may hear of it. */
    fun key(key: Key, down: Boolean, again: Boolean = false): Boolean {
        menu.key(key, down, again)
        return key != Key.Tv
    }

    /** Whatever is held on the remote, the app does not hear of it any more. */
    fun letGo() = menu.letGo()

    /** In front again after another screen, or Home was pressed. While an episode plays this does nothing. */
    fun back() {
        menu.close()
        goOn()
    }

    private fun hold() {
        held = true
        if (showing) player.pause()
    }

    private fun goOn() {
        if (!held) return
        held = false
        if (showing) {
            movedAt = clock.now()
            player.run()
        } else if (ready) {
            onReady()
        }
    }

    private fun chosen(choice: Choice) {
        when (choice) {
            Choice.Reload -> {
                held = false
                // Not "what comes after it": an episode that still waits behind the card did not have its turn.
                last = null
                drop()
                player.stop()
                ask()
            }
            Choice.Settings -> if (!screen.openSettings()) goOn()
            Choice.Cancel -> goOn()
        }
    }

    /** Forgets what plays and what comes next. */
    private fun drop() {
        question++
        asking = false
        retry()
        running()
        current = null
        ready = false
        showing = false
        text = emptyList()
        next = null
        sure = false
        preparing = null
        zero = 0
        welcome = false
        greeting = false
        misses = 0
        calmUntil = clock.now() + CALM_MS
    }

    private fun tick() {
        look()
        cover()
        // On every full second of the countdown, so that it runs evenly.
        val toZero = untilZero()
        ticking = clock.after(if (toZero > 0) minOf((toZero - 1) % 1_000 + 1, TICK_MS) else TICK_MS, ::tick)
    }

    private fun look() {
        if (current != null) {
            if (player.positionMs != position) {
                position = player.positionMs
                movedAt = clock.now()
            }
            val waits = ready || (showing && held)
            if (!waits && clock.now() - movedAt >= settings.stallMs) {
                return over(if (showing) "the picture stood still" else "no picture came")
            }
        }
        if (asking || sure || (current != null && !showing)) return
        val untilStart = untilStart() ?: return
        if (next == null) {
            if (untilStart - settings.upNextMs <= settings.prepareMs) ask()
        } else if (untilStart <= settings.prewarmMs) {
            // Asked again before it is loaded: the schedule may have changed since.
            ask()
        }
    }

    /** What the current episode still has. */
    private fun left() = player.durationMs?.minus(player.positionMs)

    private fun untilZero() = maxOf(zero - clock.now(), 0)

    /** How long until the next episode plays, the break included. Null while nobody knows. */
    private fun untilStart() = when {
        showing -> left()?.plus(settings.upNextMs)
        welcome && !greeting -> settings.welcomeMs
        else -> untilZero()
    }

    /** The server named an episode for the first time since the TV was turned on. */
    private fun greet() {
        if (!welcome || greeting) return
        greeting = true
        zero = clock.now() + settings.welcomeMs
    }

    /** Loads the next episode when it is time, behind the card. While another one still plays, nothing may disturb that. */
    private fun load() {
        val play = next ?: return
        if ((untilStart() ?: return) > settings.prewarmMs) return
        sure = true
        if (showing) return
        begin(play)
        player.open(play.url)
    }

    private fun cover() {
        val show = (current ?: next)?.show ?: preparing
        val signature = settings.signature.ifEmpty { null }
        val now = when {
            showing -> null
            show == null -> if (clock.now() < calmUntil) Card.Calm else Card.OneMoment(signature)
            else -> Card.UpNext(
                show,
                seconds = ((untilZero() + 999) / 1_000).toInt().takeIf { it > 0 },
                greeting = settings.greeting.takeIf { greeting && it.isNotEmpty() },
                signature,
            )
        }
        if (now == card && now != null) return
        card = now
        screen.show(now)
    }

    /** What plays once the last one is over, or now. Until there is an answer it asks again and again. */
    private fun ask() {
        val mine = ++question
        asking = true
        retry()
        fun again(ms: Long) {
            cover()
            retry = clock.after(ms, ::ask)
        }
        fun away(ms: Long) {
            if (next != null) {
                asking = false
                return load()
            }
            preparing = null
            calmUntil = 0
            again(ms)
        }
        cover()
        tellAll { reached ->
            if (mine != question) return@tellAll
            if (!reached) return@tellAll away(settings.retryMs)
            server.next(last, untilStart() ?: 0, wake) { answer ->
                if (mine != question) return@next
                if (answer !is Answer.Given) return@next away(settings.retryMs)
                wake = false
                heard(answer.settings)
                when (val said = answer.value) {
                    is Next.Ready -> {
                        asking = false
                        preparing = null
                        next = said.play
                        greet()
                        load()
                        cover()
                    }
                    is Next.Preparing -> {
                        next = null
                        preparing = said.show
                        greet()
                        again(said.retryMs)
                    }
                    is Next.Waiting -> {
                        next = null
                        preparing = null
                        calmUntil = 0
                        again(said.retryMs)
                    }
                }
            }
        }
    }

    private fun begin(play: Play) {
        current = play
        last = play.id
        ready = false
        showing = false
        position = 0
        movedAt = clock.now()
        text = emptyList()
        next = null
        sure = false
        preparing = null
        asking = false
        cover()
    }

    override fun onReady() {
        if (current == null || showing) return
        ready = true
        running()
        if (untilZero() > 0) running = clock.after(untilZero(), ::run) else run()
    }

    /** The card goes, and in the same moment the episode begins. */
    private fun run() {
        val play = current ?: return
        if (held) return
        ready = false
        showing = true
        zero = 0
        welcome = false
        greeting = false
        misses = 0
        error = null
        movedAt = clock.now()
        player.run()
        cover()
        tell(play, "started")
    }

    override fun onTracks(tracks: Tracks) {
        val play = current ?: return
        val picture = tracks.picture ?: return over("it has no picture")
        if (!picture.playable) return over("this TV cannot show its picture (${picture.format})")
        val sound = Sound.pick(tracks.sound)
            ?: return over(tracks.sound.firstOrNull()?.let { "this TV cannot play its sound (${it.format})" } ?: "it has no sound")
        player.sound(sound)
        val servers = play.subtitle?.let { TextTrack(SERVER, settings.language, if (it.hearingImpaired) "SDH" else null, url = it.url) }
        text = tracks.text + listOfNotNull(servers)
        subtitle()
    }

    private fun subtitle() = player.subtitles(Subtitles.pick(text, settings), settings.subtitles)

    override fun onEnd() = over(trouble = null)

    override fun onError(reason: String) = over(reason)

    /** The current episode is over, because its video ran out or because of [trouble], and the next one's turn has come. */
    private fun over(trouble: String?) {
        val play = current ?: return
        val length = player.durationMs
        val complete = showing && if (length == null) trouble == null else player.positionMs >= length * COMPLETE
        if (complete) {
            zero = clock.now() + settings.upNextMs
            tell(play, "ended")
        } else {
            // One that broke behind the card leaves the countdown as it is.
            if (showing) zero = 0 else misses++
            error = trouble ?: if (showing) "the video ended too early" else "no picture came"
            tell(play, "failed", error)
        }
        current = null
        ready = false
        showing = false
        text = emptyList()
        running()
        calmUntil = clock.now() + CALM_MS
        player.stop()

        val follows = complete && sure
        sure = false
        if (misses >= MISSES) {
            question++
            asking = true
            calmUntil = 0
            retry()
            retry = clock.after(settings.retryMs, ::ask)
        } else if (next == null || untilZero() <= settings.prewarmMs) {
            if (follows) load() else ask()
        }
        cover()
    }

    private fun heard(news: Settings?) {
        if (news == null || news == settings) return
        settings = news
        if (text.isNotEmpty()) subtitle()
    }

    private fun beat() {
        beating = clock.after(settings.heartbeatMs, ::beat)
        if (!beatOpen) beat {}
    }

    /** Tells the server how it stands, and does what the page's buttons ask for. */
    private fun beat(then: () -> Unit) {
        val state = when {
            held -> "menu"
            showing -> "playing"
            untilZero() > 0 -> "upNext"
            card is Card.OneMoment -> "waiting"
            else -> "loading"
        }
        val telling = done.toList()
        beatOpen = true
        server.heartbeat(
            Heartbeat(current?.id, state, if (showing) player.positionMs else 0, if (showing) player.durationMs else null, error, telling),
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

    /** Skip, switch and reload drop everything and ask the server; `skip-break` starts the Up Next countdown first. */
    private fun obey(commands: List<Command>) {
        val fresh = commands.filter { obeyed.add(it.id) }
        while (obeyed.size > MAX_MEMORY) obeyed.remove(obeyed.first())
        if (fresh.isEmpty()) return
        done += fresh.map { it.id }
        while (done.size > MAX_MEMORY) done.remove(done.first())
        val withBreak = fresh.any { it.what == "skip-break" }
        drop()
        if (withBreak) zero = clock.now() + settings.upNextMs
        player.stop()
        cover()
        val mine = question
        beat { if (mine == question) ask() }
    }

    private fun tell(play: Play, what: String, reason: String? = null) {
        if (untold.size >= MAX_MEMORY) untold.removeFirst()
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
