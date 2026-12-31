package gramtv.tv

/**
 * Chooses the subtitles. Media3 cannot: it does not read a video's "hearing impaired" mark, and it calls every track without a language
 * English. So the name someone gave the track decides.
 */
object Subtitles {
    fun pick(tracks: List<TextTrack>, settings: Settings): TextTrack? = tracks
        .filter { speaks(it, settings.language) }
        .minWithOrNull(
            compareBy(
                { isPartial(it) },
                // Those inside are timed to this very copy.
                { it.url != null },
                { it.picture },
                { isForHearingImpaired(it) != settings.preferHearingImpaired },
            ),
        )

    private val HEARING_IMPAIRED = setOf("sdh", "cc", "hi", "hoh", "hearing", "deaf", "captions", "caption")
    private val NOT = setOf("no", "non", "not", "without")
    private val PARTIAL = setOf("forced", "foreign", "commentary")
    private val SONGS = setOf("signs", "songs", "lyrics", "karaoke")

    /** Names of languages as they stand in track names, in English and in the language itself. */
    private val LANGUAGES = mapOf(
        "en" to setOf("english", "eng"),
        "es" to setOf("spanish", "español", "espanol", "castellano", "latino"),
        "fr" to setOf("french", "français", "francais"),
        "de" to setOf("german", "deutsch"),
        "it" to setOf("italian", "italiano"),
        "pt" to setOf("portuguese", "português", "portugues"),
        "nl" to setOf("dutch", "nederlands"),
        "sv" to setOf("swedish", "svenska"),
        "no" to setOf("norwegian", "norsk"),
        "da" to setOf("danish", "dansk"),
        "fi" to setOf("finnish", "suomi"),
        "pl" to setOf("polish", "polski"),
        "cs" to setOf("czech", "čeština"),
        "hu" to setOf("hungarian", "magyar"),
        "ro" to setOf("romanian", "română", "romana"),
        "el" to setOf("greek", "ελληνικά"),
        "tr" to setOf("turkish", "türkçe"),
        "ru" to setOf("russian", "русский"),
        "uk" to setOf("ukrainian", "українська"),
        "he" to setOf("hebrew", "עברית"),
        "ar" to setOf("arabic", "العربية"),
        "hi" to setOf("hindi", "हिन्दी"),
        "ja" to setOf("japanese", "日本語"),
        "ko" to setOf("korean", "한국어"),
        "zh" to setOf("chinese", "mandarin", "cantonese", "中文"),
        "vi" to setOf("vietnamese"),
        "th" to setOf("thai"),
        "id" to setOf("indonesian"),
    )

    private fun words(track: TextTrack) = track.label.orEmpty().lowercase().split(Regex("[^\\p{L}\\p{M}]+")).filter { it.isNotEmpty() }

    /** The name of the track goes before the language it is marked with. */
    private fun speaks(track: TextTrack, wanted: String): Boolean {
        val named = words(track).mapNotNull { word -> LANGUAGES.entries.find { word in it.value }?.key }
        return if (named.isNotEmpty()) wanted in named else track.language?.substringBefore('-') == wanted
    }

    private fun isForHearingImpaired(track: TextTrack): Boolean {
        val words = words(track)
        return words.withIndex().any { (i, word) -> word in HEARING_IMPAIRED && words.getOrNull(i - 1) !in NOT }
    }

    /** Only some of what is said: foreign dialogue, signs, or somebody talking about the film. */
    private fun isPartial(track: TextTrack): Boolean {
        val words = words(track)
        return track.forced || words.any { it in PARTIAL } || (words.any { it in SONGS } && !isForHearingImpaired(track))
    }
}
