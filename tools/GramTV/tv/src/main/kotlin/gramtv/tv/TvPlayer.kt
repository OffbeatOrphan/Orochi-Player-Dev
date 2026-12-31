package gramtv.tv

import android.content.Context
import android.util.Log
import android.view.SurfaceView
import android.view.View
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM
import androidx.media3.common.Player.STATE_ENDED
import androidx.media3.common.Player.STATE_READY
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.SubtitleView
import androidx.media3.common.Tracks as MediaTracks

private const val MB = 1024 * 1024

/** Media3's ExoPlayer behind the controller's few words. It is made with the first video, not when the app starts. */
class TvPlayer(
    private val context: Context,
    private val surface: SurfaceView,
    private val frame: AspectRatioFrameLayout,
    private val subtitles: SubtitleView,
) : Player {
    lateinit var listener: Player.Listener

    private var exo: ExoPlayer? = null

    /** The time of the last picture on the screen. Written by Media3's playback thread. */
    @Volatile private var pictureMs = 0L
    private var pictured = false
    private var ended = false
    private var text = emptyMap<Int, MediaTracks.Group>()
    private var side: SideSubtitle? = null

    override val positionMs get() = pictureMs
    override val durationMs get() = exo?.duration?.takeIf { it != C.TIME_UNSET }

    override fun open(url: String) {
        val exo = exo ?: make().also { exo = it }
        begin()
        exo.playWhenReady = false
        exo.setMediaSource(source(url))
        exo.prepare()
    }

    override fun queue(url: String) {
        exo?.addMediaSource(source(url))
    }

    override fun openQueued() {
        begin()
        exo?.seekToNextMediaItem()
    }

    override fun run() {
        Log.i("GramTV", "runs")
        exo?.play()
    }

    override fun stop() {
        closeSide()
        exo?.stop()
        exo?.clearMediaItems()
    }

    override fun release() {
        closeSide()
        exo?.release()
        exo = null
    }

    override fun subtitles(track: TextTrack?, shown: Boolean) {
        subtitles.visibility = if (shown) View.VISIBLE else View.INVISIBLE
        if (side?.url != track?.url) {
            closeSide()
            side = track?.url?.let { SideSubtitle(it, subtitles, ::positionMs) }
        }
        val exo = exo ?: return
        val group = text[track?.id]?.mediaTrackGroup
        // A video that cannot be searched would start again from 0:00 for another track.
        if (pictureMs > 0 && !exo.isCurrentMediaItemSeekable) return
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, group == null)
            .apply { if (group != null) addOverride(TrackSelectionOverride(group, 0)) }
            .build()
    }

    private fun closeSide() {
        side?.close()
        side = null
    }

    private fun begin() {
        closeSide()
        pictureMs = 0
        pictured = false
        ended = false
    }

    private fun source(url: String) = ProgressiveMediaSource.Factory(HubSource.factory)
        .setLoadErrorHandlingPolicy(HubSource.patience)
        .createMediaSource(MediaItem.fromUri(url))

    private fun make(): ExoPlayer {
        // The TV's own decoders first; FFmpeg for the sound they do not know (DTS, TrueHD).
        val renderers = DefaultRenderersFactory(context)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
            .setEnableDecoderFallback(true)
        // As many minutes as fit, so a break the Hub mends in 45 seconds stays unseen. The other half of the heap is for the rest.
        val bytes = minOf(Runtime.getRuntime().maxMemory() / 2, 128L * MB).toInt()
        val load = DefaultLoadControl.Builder()
            .setBufferDurationsMs(600_000, 600_000, 1_000, 2_000)
            .setTargetBufferBytes(bytes)
            .build()
        val exo = ExoPlayer.Builder(context, renderers)
            .setLoadControl(load)
            .setPauseAtEndOfMediaItems(true)
            .setUsePlatformDiagnostics(false)
            // No handling of audio focus: another app that wants to be heard must not pause the TV for good.
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(),
                false,
            )
            .build()
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setPreferredAudioLanguage("en")
            // Subtitles are chosen by the controller alone.
            .setIgnoredTextSelectionFlags(C.SELECTION_FLAG_DEFAULT or C.SELECTION_FLAG_FORCED)
            .build()
        exo.setVideoSurfaceView(surface)
        exo.setVideoFrameMetadataListener { timeUs, _, _, _ -> pictureMs = timeUs / 1_000 }
        exo.addListener(Watcher())
        return exo
    }

    private inner class Watcher : androidx.media3.common.Player.Listener {
        override fun onRenderedFirstFrame() {
            Log.i("GramTV", "first picture")
            pictured = true
            ready()
        }

        private fun ready() {
            if (pictured && exo?.playbackState == STATE_READY) listener.onReady()
        }

        override fun onTracksChanged(tracks: MediaTracks) {
            if (tracks.isEmpty) return
            text = tracks.groups.withIndex()
                .filter { (_, group) -> group.type == C.TRACK_TYPE_TEXT && group.isTrackSupported(0) }
                .associate { (id, group) -> id to group }
            listener.onTracks(
                Tracks(
                    text = text.map { (id, group) ->
                        val format = group.getTrackFormat(0)
                        TextTrack(
                            id,
                            format.language,
                            format.label,
                            forced = format.selectionFlags and C.SELECTION_FLAG_FORCED != 0,
                            picture = setOf(format.sampleMimeType, format.codecs).any { it in PICTURES },
                        )
                    },
                    picture = tracks.isTypeSupported(C.TRACK_TYPE_VIDEO, true),
                    sound = tracks.isTypeSupported(C.TRACK_TYPE_AUDIO, true),
                ),
            )
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            if (reason == PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) end()
        }

        override fun onPlaybackStateChanged(state: Int) {
            if (state == STATE_READY) ready()
            if (state == STATE_ENDED) end()
        }

        private fun end() {
            if (ended) return
            ended = true
            Log.i("GramTV", "last picture was at $pictureMs of $durationMs")
            listener.onEnd()
        }

        override fun onPlayerError(error: PlaybackException) {
            Log.w("GramTV", "failed", error)
            val lost = generateSequence<Throwable>(error) { it.cause }.firstNotNullOfOrNull { it as? HubSource.Lost }
            val kind = error.errorCodeName.removePrefix("ERROR_CODE_").replace('_', ' ').lowercase()
            listener.onError(lost?.message ?: "the video does not play ($kind)")
        }

        override fun onVideoSizeChanged(size: VideoSize) {
            if (size.height > 0) frame.setAspectRatio(size.width * size.pixelWidthHeightRatio / size.height)
        }

        override fun onCues(cues: CueGroup) {
            if (side == null) subtitles.setCues(cues.cues)
        }
    }

    private companion object {
        val PICTURES = setOf(MimeTypes.APPLICATION_PGS, MimeTypes.APPLICATION_VOBSUB, MimeTypes.APPLICATION_DVBSUBS)
    }
}
