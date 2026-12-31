package gramtv.tv

private const val ENGLISH = "en"

/** Chooses the sound: English that tells the story itself. Null when this TV can play none of it. */
object Sound {
    fun pick(tracks: List<SoundTrack>): SoundTrack? = tracks
        .filter { it.playable }
        .minWithOrNull(
            compareBy(
                { isAside(it) },
                {
                    val languages = Names.languages(it.label, it.language)
                    if (languages == null) 1 else if (ENGLISH in languages) 0 else 2
                },
                { !it.standard },
            ),
        )

    private val ASIDES = setOf(
        "commentary", "commentaries", "description", "descriptions", "descriptive", "described", "dvs", "ad", "impaired", "isolated", "score",
    )

    /** Somebody talks about the film, or describes it. */
    private fun isAside(track: SoundTrack) = track.aside || Names.words(track.label).any { it in ASIDES }
}
