package gramtv.tv

/**
 * Chooses the subtitles. Media3 cannot: it does not read a video's "hearing impaired" mark, and it calls every track without a language
 * English. So the name someone gave the track decides.
 */
object Subtitles {
    fun pick(tracks: List<TextTrack>, settings: Settings): TextTrack? = tracks
        .filter { Names.speaks(it.label, it.language, settings.language) && !isAside(it) }
        .minWithOrNull(
            compareBy(
                { isForced(it) },
                // Those inside are timed to this very copy.
                { it.url != null },
                { it.picture },
                { isForHearingImpaired(it) != settings.preferHearingImpaired },
            ),
        )

    private val HEARING_IMPAIRED = setOf("sdh", "cc", "hi", "hoh", "hearing", "deaf", "captions", "caption")
    private val NOT = setOf("no", "non", "not", "without")
    private val FORCED = setOf("forced", "foreign")
    private val COMMENTARY = setOf("commentary", "commentaries")
    private val SONGS = setOf("signs", "songs", "lyrics", "karaoke")

    private fun isForHearingImpaired(track: TextTrack): Boolean {
        val words = Names.words(track.label)
        return words.withIndex().any { (i, word) -> word in HEARING_IMPAIRED && words.getOrNull(i - 1) !in NOT }
    }

    /** Only what is said in a foreign language. That is still better than nothing. */
    private fun isForced(track: TextTrack) = track.forced || Names.words(track.label).any { it in FORCED }

    /** Nothing of what is said, but signs and songs, or somebody talking about the film. Never shown. */
    private fun isAside(track: TextTrack): Boolean {
        val words = Names.words(track.label)
        return words.any { it in COMMENTARY } || (words.any { it in SONGS } && !isForHearingImpaired(track))
    }
}
