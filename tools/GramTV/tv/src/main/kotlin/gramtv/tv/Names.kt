package gramtv.tv

/** What the names of tracks say. People write them by hand, so they are read word by word. */
object Names {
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

    fun words(name: String?) = name.orEmpty().lowercase().split(Regex("[^\\p{L}\\p{M}]+")).filter { it.isNotEmpty() }

    /** The language of a track. Its name goes before its mark: Media3 calls a Matroska track without a mark English. Null: nobody knows. */
    fun languages(name: String?, mark: String?): List<String>? =
        words(name).mapNotNull { word -> LANGUAGES.entries.find { word in it.value }?.key }.ifEmpty { null }
            ?: mark?.let { listOf(it.substringBefore('-')) }

    fun speaks(name: String?, mark: String?, wanted: String) = wanted in languages(name, mark).orEmpty()
}
