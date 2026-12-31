package gramtv.tv

import androidx.media3.common.PlaybackException

/** One of Media3's error codes in words for the page. Its own name for it stands in the TV's log. [format]: what it was about. */
fun trouble(code: Int, format: String?): String {
    val what = when (code) {
        PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED, PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED ->
            "this TV does not know this kind of video file"
        // The codes come in thousands: reading, understanding the file, decoding, sound.
        in 2_000..2_999 -> "the connection broke off"
        in 3_000..3_999 -> "the video file is damaged"
        in 4_000..4_999 -> "this TV cannot play it"
        in 5_000..5_999 -> "the TV's sound did not work"
        else -> "the video does not play"
    }
    return if (format == null) what else "$what ($format)"
}
