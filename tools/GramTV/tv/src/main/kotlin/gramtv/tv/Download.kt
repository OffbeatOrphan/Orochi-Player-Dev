package gramtv.tv

import java.io.IOException
import java.net.HttpURLConnection

private const val DEADLINE_MS = 30_000L

/** A small file, whole or not at all: an [IOException] when it is longer than [most] bytes, redirects, or when nobody has [wanted] it for a while. */
fun download(url: String, most: Int, wanted: () -> Boolean): ByteArray {
    val target = httpUrl(url) ?: throw IOException("not an http address")
    val http = target.openConnection() as HttpURLConnection
    try {
        http.connectTimeout = 5_000
        http.readTimeout = 20_000
        http.instanceFollowRedirects = false
        if (http.responseCode != 200) throw IOException("${http.responseCode}")
        return readBounded(http, most, DEADLINE_MS, wanted)
    } finally {
        http.disconnect()
    }
}
