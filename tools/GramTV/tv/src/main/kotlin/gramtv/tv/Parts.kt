package gramtv.tv

/** What the controller knows of the world: plain Kotlin, so its rules run in tests without a TV. Times are milliseconds. */

data class Settings(
    val subtitles: Boolean = true,
    val language: String = "en",
    val preferHearingImpaired: Boolean = true,
    val prepareMs: Long = 240_000,
    val prewarmMs: Long = 20_000,
    val upNextMs: Long = 180_000,
    val welcomeMs: Long = 60_000,
    val greeting: String = "",
    val signature: String = "",
    val stallMs: Long = 20_000,
    val retryMs: Long = 15_000,
    val heartbeatMs: Long = 5_000,
)

/** One showing of one episode. */
data class Play(val id: String, val show: String, val url: String, val subtitle: ServerSubtitle? = null)

/** A subtitle file the server found for this very video. */
data class ServerSubtitle(val url: String, val hearingImpaired: Boolean)

data class PlayEvent(val playId: String, val what: String, val positionMs: Long, val durationMs: Long?, val reason: String? = null)

data class Heartbeat(
    val playId: String?,
    val state: String,
    val positionMs: Long,
    val durationMs: Long?,
    val error: String?,
    val done: List<String>,
)

data class Command(val id: String, val what: String)

/** The schedule server's answers. */
sealed interface Answer<out T> {
    data class Given<T>(val value: T, val settings: Settings?) : Answer<T>

    /** The server is there and does not take this. Asking the same again changes nothing. */
    data object Refused : Answer<Nothing>

    data object Unreachable : Answer<Nothing>
}

sealed interface Next {
    data class Ready(val play: Play) : Next
    data class Preparing(val show: String, val retryMs: Long) : Next
    data class Waiting(val retryMs: Long) : Next
}

/** The calls of API.md. Each answer comes later, on the controller's own thread. */
interface Server {
    fun next(after: String?, inMs: Long, wake: Boolean, answer: (Answer<Next>) -> Unit)
    fun event(event: PlayEvent, answer: (Answer<Unit>) -> Unit)
    fun heartbeat(beat: Heartbeat, answer: (Answer<List<Command>>) -> Unit)
}

/** A subtitle: a track of the video, whose [id] means something to the player only, or the server's, which has a [url]. */
data class TextTrack(
    val id: Int,
    val language: String?,
    val label: String?,
    val forced: Boolean = false,
    val picture: Boolean = false,
    val url: String? = null,
)

/** A sound track. [aside]: marked as a commentary, or as a description for the blind. [format] is its name in words people know. */
data class SoundTrack(
    val id: Int,
    val language: String?,
    val label: String?,
    val format: String,
    val playable: Boolean = true,
    val standard: Boolean = false,
    val aside: Boolean = false,
)

data class PictureTrack(val format: String, val playable: Boolean = true)

/** What is in the video. [picture] is the film itself, never a cover; null when there is none. */
data class Tracks(val text: List<TextTrack>, val sound: List<SoundTrack>, val picture: PictureTrack?)

/** One video now and at most one behind it, each from 0:00. */
interface Player {
    /** How far the picture got: the time of the last one shown, not of a clock that runs on without a picture. */
    val positionMs: Long

    /** Null while unknown. */
    val durationMs: Long?

    /** Drops everything and opens this one: it stands on its first picture until [run]. */
    fun open(url: String)

    /** Loads this one behind the current one, which plays on to its last picture and stops there. */
    fun queue(url: String)

    /** Opens the queued one, as [open] does. */
    fun openQueued()

    fun run()

    /** Stands still on its picture until [run]. */
    fun pause()

    fun sound(track: SoundTrack)

    fun subtitles(track: TextTrack?, shown: Boolean)

    /** Drops everything. */
    fun stop()

    /** Drops everything and gives the TV's decoders back. */
    fun release()

    interface Listener {
        /** The first picture is there, and enough behind it to go on without a pause. */
        fun onReady()
        fun onTracks(tracks: Tracks)
        fun onEnd()
        fun onError(reason: String)
    }
}

/** What covers the picture. */
sealed interface Card {
    /** [seconds] until it starts, or null when it starts as soon as it is ready. */
    data class UpNext(val show: String, val seconds: Int?, val greeting: String? = null, val signature: String? = null) : Card

    /** The server or the Hub is away. */
    data class OneMoment(val signature: String? = null) : Card

    /** No words yet: the answer is a blink away. */
    data object Calm : Card
}

/** What the maintenance menu offers, from top to bottom. */
enum class Choice { Reload, Settings, Cancel }

interface Screen {
    /** Null: no card, only the picture. */
    fun show(card: Card?)

    /** The maintenance menu, over everything else, with this choice marked. Null: no menu. */
    fun menu(marked: Choice?)

    /** Android's own settings, in front of the app. False when this TV has none. */
    fun openSettings(): Boolean
}

interface Clock {
    /** Never jumps, whatever the time of day does. */
    fun now(): Long

    /** The answer calls it off. */
    fun after(ms: Long, then: () -> Unit): () -> Unit
}
