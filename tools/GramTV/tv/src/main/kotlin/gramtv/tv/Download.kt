package gramtv.tv

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** A small file, whole or not at all: an [IOException] when it is longer than [most] bytes, or when nobody has [wanted] it for a while. */
fun download(url: String, most: Int, wanted: () -> Boolean): ByteArray {
    val http = URL(url).openConnection() as HttpURLConnection
    try {
        http.connectTimeout = 5_000
        http.readTimeout = 20_000
        if (http.responseCode != 200) throw IOException("${http.responseCode}")
        val all = ByteArrayOutputStream()
        val some = ByteArray(16_384)
        while (true) {
            if (!wanted()) throw IOException("not wanted any more")
            val read = http.inputStream.read(some)
            if (read < 0) return all.toByteArray()
            all.write(some, 0, read)
            if (all.size() > most) throw IOException("far too long")
        }
    } finally {
        http.disconnect()
    }
}
