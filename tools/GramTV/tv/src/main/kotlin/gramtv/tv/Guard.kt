package gramtv.tv

import androidx.media3.common.util.Log as MediaLog
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.PrintWriter
import java.io.StringWriter
import java.net.HttpURLConnection
import java.net.MalformedURLException
import java.net.URL

private val URL_WITH_PATH = Regex("""(?i)\b([a-z][a-z0-9+.-]*://)(?:[^\s/@"'<>)\]]+@)?([^/\s"'<>)\]]*)(/[^\s"'<>)\]]*)""")

/** Accepts only plain http or https URLs with a host and no whitespace or control characters. */
internal fun httpUrl(raw: String): URL? {
    if (raw.isEmpty() || raw.any { it.isWhitespace() || Character.isISOControl(it) }) return null
    val url = try {
        URL(raw)
    } catch (_: MalformedURLException) {
        return null
    }
    val scheme = url.protocol.lowercase()
    return url.takeIf { (scheme == "http" || scheme == "https") && url.host.isNotEmpty() }
}

/** True when [candidate] has the exact same scheme, host and port as [base]. */
internal fun sameOrigin(base: URL, candidate: URL): Boolean {
    fun effectivePort(url: URL) = if (url.port != -1) url.port else url.defaultPort
    return base.protocol.equals(candidate.protocol, ignoreCase = true) &&
        base.host.equals(candidate.host, ignoreCase = true) &&
        effectivePort(base) == effectivePort(candidate)
}

/** Strips control and BiDi/format characters, collapses whitespace, and caps length for safe display. */
internal fun cleanText(raw: String, max: Int = 200): String {
    val out = StringBuilder(minOf(raw.length, max))
    var space = false
    for (ch in raw) {
        if (out.length >= max) break
        when {
            ch.isWhitespace() -> if (out.isNotEmpty()) space = true
            Character.isISOControl(ch) || Character.getType(ch) == Character.FORMAT.toInt() -> continue
            else -> {
                if (space && out.length < max) {
                    out.append(' ')
                    space = false
                }
                if (out.length < max) out.append(ch)
            }
        }
    }
    return out.toString()
}

/** Replaces URL paths, queries and userinfo so a Hub key in a video address never reaches logs. */
internal fun redactUrls(text: String): String = URL_WITH_PATH.replace(text, "$1$2/<redacted>")

/** Formats a throwable and its cause chain with all URL paths redacted. */
internal fun redactError(error: Throwable): String =
    StringWriter().also { error.printStackTrace(PrintWriter(it)) }.toString().let(::redactUrls)

/** Media3 logger that strips URL paths/keys from both messages and throwables before passing them to [sink]. */
internal fun safeMedia3Logger(sink: (level: Int, tag: String, message: String) -> Unit): MediaLog.Logger {
    fun send(level: Int, tag: String, message: String, throwable: Throwable?) {
        val full = if (throwable == null) message else "$message\n${redactError(throwable)}"
        sink(level, tag, redactUrls(full))
    }
    return object : MediaLog.Logger {
        override fun d(tag: String, message: String, throwable: Throwable?) = send(MediaLog.LOG_LEVEL_ALL, tag, message, throwable)
        override fun i(tag: String, message: String, throwable: Throwable?) = send(MediaLog.LOG_LEVEL_INFO, tag, message, throwable)
        override fun w(tag: String, message: String, throwable: Throwable?) = send(MediaLog.LOG_LEVEL_WARNING, tag, message, throwable)
        override fun e(tag: String, message: String, throwable: Throwable?) = send(MediaLog.LOG_LEVEL_ERROR, tag, message, throwable)
    }
}

/** Reads an HTTP body up to [most] bytes within [deadlineMs], aborting if [wanted] becomes false. */
internal fun readBounded(http: HttpURLConnection, most: Int, deadlineMs: Long, wanted: () -> Boolean = { true }): ByteArray {
    if (http.contentLengthLong > most) throw IOException("far too long")
    val deadline = System.nanoTime() + deadlineMs * 1_000_000L
    val all = ByteArrayOutputStream()
    val some = ByteArray(16_384)
    http.inputStream.use { input ->
        while (true) {
            if (!wanted()) throw IOException("not wanted any more")
            if (System.nanoTime() > deadline) throw IOException("took too long")
            val read = input.read(some)
            if (read < 0) return all.toByteArray()
            if (all.size() + read > most) throw IOException("far too long")
            all.write(some, 0, read)
        }
    }
}
