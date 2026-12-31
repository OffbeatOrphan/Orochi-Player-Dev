package gramtv.tv

import android.content.Context
import android.util.Log
import android.view.SurfaceView
import android.view.View
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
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
import androidx.media3.exoplayer.ExoPlaybackException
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
    private var groups = emptyList<MediaTracks.Group>()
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
        exo?.let { Log.i("GramTV", "runs: ${it.videoFormat?.let(::nameOf)}, ${it.audioFormat?.let(::nameOf)} ${it.audioFormat?.language}") }
        exo?.play()
    }

    override fun pause() {
        exo?.pause()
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

    override fun sound(track: SoundTrack) = choose(C.TRACK_TYPE_AUDIO, groups.getOrNull(track.id))

    override fun subtitles(track: TextTrack?, shown: Boolean) {
        subtitles.visibility = if (shown) View.VISIBLE else View.INVISIBLE
        if (side?.url != track?.url) {
            closeSide()
            side = track?.url?.let { SideSubtitle(it, subtitles, ::positionMs) }
        }
        choose(C.TRACK_TYPE_TEXT, groups.getOrNull(track?.id ?: -1))
    }

    /** Null: none of this type. */
    private fun choose(type: Int, group: MediaTracks.Group?) {
        val exo = exo ?: return
        // A video that cannot be searched would start again from 0:00 for another track.
        if (pictureMs > 0 && !exo.isCurrentMediaItemSeekable) return
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(type)
            .setTrackTypeDisabled(type, group == null)
            .apply { if (group != null) addOverride(TrackSelectionOverride(group.mediaTrackGroup, 0)) }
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
            // The controller chooses sound and subtitles. This is only the likeliest sound, so that it seldom has to change it.
            .setPreferredAudioLanguage("en")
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
            groups = tracks.groups
            // A cover, which some copies have as a second video track, is no film.
            val film = groups.filter { it.type == C.TRACK_TYPE_VIDEO && it.format.sampleMimeType !in COVERS }
            listener.onTracks(
                Tracks(
                    text = groups.withIndex().filter { (_, group) -> group.type == C.TRACK_TYPE_TEXT && group.isTrackSupported(0) }
                        .map { (id, group) -> textTrack(id, group.format) },
                    sound = groups.withIndex().filter { (_, group) -> group.type == C.TRACK_TYPE_AUDIO }
                        .map { (id, group) -> soundTrack(id, group.format, group.isTrackSupported(0, true)) },
                    picture = film.maxByOrNull { it.isTrackSupported(0, true) }
                        ?.let { PictureTrack(nameOf(it.format), it.isTrackSupported(0, true)) },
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
            val format = (error as? ExoPlaybackException)?.rendererFormat
            val kind = error.errorCodeName.removePrefix("ERROR_CODE_").replace('_', ' ').lowercase()
            listener.onError(
                when {
                    lost != null -> lost.message!!
                    format != null -> "this TV cannot play it (${nameOf(format)}, $kind)"
                    else -> "the video does not play ($kind)"
                },
            )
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
        val COVERS = setOf(MimeTypes.VIDEO_MJPEG, MimeTypes.IMAGE_JPEG, MimeTypes.IMAGE_PNG)

        val MediaTracks.Group.format get() = getTrackFormat(0)

        fun textTrack(id: Int, format: Format) = TextTrack(
            id,
            format.language,
            format.label,
            forced = format.selectionFlags and C.SELECTION_FLAG_FORCED != 0,
            picture = setOf(format.sampleMimeType, format.codecs).any { it in PICTURES },
        )

        fun soundTrack(id: Int, format: Format, playable: Boolean) = SoundTrack(
            id,
            format.language,
            format.label,
            nameOf(format),
            playable,
            standard = format.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0,
            aside = format.roleFlags and (C.ROLE_FLAG_COMMENTARY or C.ROLE_FLAG_DESCRIBES_VIDEO) != 0,
        )

        /** A format in the words that stand on a box. */
        fun nameOf(format: Format): String = when (val type = format.sampleMimeType) {
            MimeTypes.VIDEO_H264 -> "H.264"
            MimeTypes.VIDEO_H265 -> "H.265"
            MimeTypes.VIDEO_AV1 -> "AV1"
            MimeTypes.VIDEO_VP9 -> "VP9"
            MimeTypes.VIDEO_VC1 -> "VC-1"
            MimeTypes.VIDEO_MPEG2 -> "MPEG-2"
            MimeTypes.VIDEO_MP4V -> "MPEG-4"
            MimeTypes.VIDEO_DOLBY_VISION -> "Dolby Vision"
            MimeTypes.AUDIO_AAC -> "AAC"
            MimeTypes.AUDIO_AC3 -> "Dolby Digital"
            MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> "Dolby Digital Plus"
            MimeTypes.AUDIO_TRUEHD -> "Dolby TrueHD"
            MimeTypes.AUDIO_DTS -> "DTS"
            MimeTypes.AUDIO_DTS_HD, MimeTypes.AUDIO_DTS_EXPRESS -> "DTS-HD"
            else -> type?.substringAfter('/') ?: "unknown"
        }.let { if (format.height > 0) "$it ${format.width}x${format.height}" else it }
    }
}
