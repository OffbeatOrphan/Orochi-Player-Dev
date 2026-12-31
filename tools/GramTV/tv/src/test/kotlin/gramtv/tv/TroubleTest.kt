package gramtv.tv

import androidx.media3.common.PlaybackException
import org.junit.Assert.assertEquals
import org.junit.Test

/** What the page says about an episode that failed is for people. */
class TroubleTest {
    @Test
    fun `the player's errors in plain words`() {
        assertEquals("the connection broke off", trouble(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, null))
        assertEquals("the video file is damaged", trouble(PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED, null))
        assertEquals("this TV does not know this kind of video file", trouble(PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED, null))
        assertEquals("this TV cannot play it (H.265 3840x2160)", trouble(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, "H.265 3840x2160"))
        assertEquals("this TV cannot play it", trouble(PlaybackException.ERROR_CODE_DECODING_FAILED, null))
        assertEquals("the TV's sound did not work (DTS)", trouble(PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED, "DTS"))
        assertEquals("the video does not play", trouble(PlaybackException.ERROR_CODE_UNSPECIFIED, null))
    }
}
