package gramtv.tv

import androidx.media3.common.util.Log as MediaLog
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer as Socket
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Security tests reaching the real callers: HttpServer, HubStream, download(), and install.sh. */
class SecurityTest {
    @Rule @JvmField val tmp = TemporaryFolder()

    private val sockets = mutableListOf<Socket>()

    @After
    fun closeSockets() {
        sockets.forEach { it.stop(0) }
        sockets.clear()
    }

    private fun startServer(handle: (HttpExchange) -> Unit): Socket =
        Socket.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
            createContext("/", handle)
            start()
            sockets += this
        }

    private fun <T> await(call: ((Answer<T>) -> Unit) -> Unit): Answer<T> {
        val out = LinkedBlockingQueue<Answer<T>>()
        call { out += it }
        return checkNotNull(out.poll(15, TimeUnit.SECONDS)) { "timed out waiting for answer" }
    }

    @Test
    fun `oversized server response is refused without reading unbounded bytes`() {
        val sent = AtomicInteger(0)
        val socket = startServer { call ->
            check(call.requestBody.use { it.readBytes() }.isNotEmpty())
            call.sendResponseHeaders(200, 0)
            val chunk = ByteArray(32_768) { 'a'.code.toByte() }
            try {
                call.responseBody.use { out ->
                    repeat(256) {
                        out.write(chunk)
                        out.flush()
                        sent.addAndGet(chunk.size)
                    }
                }
            } catch (_: IOException) {
                // Expected once the client hangs up.
            }
        }
        val server = HttpServer("http://127.0.0.1:${socket.address.port}", "1") { it() }
        try {
            assertEquals(Answer.Unreachable, await { server.next(null, 0, true, it) })
            assertTrue("client should hang up before reading 8 MB, sent=${sent.get()}", sent.get() < 6_000_000)
        } finally {
            server.close()
        }
    }

    @Test
    fun `non-http video address is refused by HttpServer and HubStream`() {
        val badUrls = listOf("file:///etc/hosts", "content://settings/secure", "ftp://192.0.2.1/a.mkv", "not a url")
        for (bad in badUrls) {
            val socket = startServer { call ->
                check(call.requestBody.use { it.readBytes() }.isNotEmpty())
                val json = """{"state":"ready","play":{"playId":"p1","show":"Harbor","url":"$bad","subtitle":null}}""".toByteArray()
                call.sendResponseHeaders(200, json.size.toLong())
                call.responseBody.use { it.write(json) }
            }
            val server = HttpServer("http://127.0.0.1:${socket.address.port}", "1") { it() }
            try {
                assertEquals("HttpServer must refuse $bad", Answer.Unreachable, await { server.next(null, 0, false, it) })
            } finally {
                server.close()
            }

            val stream = HubStream()
            try {
                assertThrows("HubStream must reject $bad as Lost", HubStream.Lost::class.java) {
                    stream.open(bad, 0, null)
                }
            } finally {
                stream.close()
            }
        }
    }

    @Test
    fun `cross-origin and non-http subtitle URLs are dropped by HttpServer`() {
        val trapHits = AtomicInteger(0)
        val trap = startServer { call ->
            trapHits.incrementAndGet()
            call.sendResponseHeaders(200, 0)
            call.responseBody.close()
        }
        val badSubs = listOf(
            "http://127.0.0.1:${trap.address.port}/api/tv/subtitle/p1",
            "http://192.0.2.9:1350/api/tv/subtitle/p1",
            "file:///etc/hosts",
        )
        for (badSub in badSubs) {
            val socket = startServer { call ->
                check(call.requestBody.use { it.readBytes() }.isNotEmpty())
                val json = """{"state":"ready","play":{"playId":"p1","show":"Harbor","url":"http://192.0.2.1:1337/k/play/v",
                    "subtitle":{"url":"$badSub","hearingImpaired":true}}}""".toByteArray()
                call.sendResponseHeaders(200, json.size.toLong())
                call.responseBody.use { it.write(json) }
            }
            val server = HttpServer("http://127.0.0.1:${socket.address.port}", "1") { it() }
            try {
                val ans = await { server.next(null, 0, false, it) } as Answer.Given<Next>
                val ready = ans.value as Next.Ready
                assertNull("cross-origin/non-http subtitle $badSub must be dropped", ready.play.subtitle)
            } finally {
                server.close()
            }
        }
        assertEquals(0, trapHits.get())
    }

    @Test
    fun `download refuses redirects, non-http schemes, and declared oversized bodies`() {
        val trapHits = AtomicInteger(0)
        val trap = startServer { call ->
            trapHits.incrementAndGet()
            val data = "secret".toByteArray()
            call.sendResponseHeaders(200, data.size.toLong())
            call.responseBody.use { it.write(data) }
        }
        val redirector = startServer { call ->
            call.responseHeaders.add("Location", "http://127.0.0.1:${trap.address.port}/sub.srt")
            call.sendResponseHeaders(302, -1)
            call.close()
        }
        assertThrows(IOException::class.java) {
            download("http://127.0.0.1:${redirector.address.port}/s", most = 10_000) { true }
        }
        assertEquals("download must not follow redirect", 0, trapHits.get())

        assertThrows(IOException::class.java) {
            download("file:///etc/hosts", most = 10_000) { true }
        }

        val big = startServer { call ->
            call.sendResponseHeaders(200, 500_000L)
            call.responseBody.close()
        }
        assertThrows(IOException::class.java) {
            download("http://127.0.0.1:${big.address.port}/s", most = 10_000) { true }
        }
    }

    @Test
    fun `card text is sanitized and capped, timers are clamped, and commands are bounded`() {
        val longShow = "\u001b[31mHarbor\u202e\n\tLights " + "x".repeat(500)
        val longGreeting = "Good\u0007\u202e\nmorning! " + "y".repeat(500)
        val longSig = "Love,\r\n\u202eme " + "z".repeat(500)
        val socket = startServer { call ->
            check(call.requestBody.use { it.readBytes() }.isNotEmpty())
            val json = if (call.requestURI.path.endsWith("/next")) {
                """{"state":"ready","play":{"playId":"p1","show":${org.json.JSONObject.quote(longShow)},
                    "url":"http://192.0.2.1:1337/k/play/v","subtitle":null},
                    "settings":{"prepareMs":1,"prewarmMs":1,"upNextMs":${Long.MAX_VALUE},"welcomeMs":${Long.MAX_VALUE},
                    "stallMs":1,"retryMs":1,"heartbeatMs":1,
                    "card":{"greeting":${org.json.JSONObject.quote(longGreeting)},"signature":${org.json.JSONObject.quote(longSig)}}}}"""
            } else {
                val cmds = (1..200).joinToString(",") { """{"id":"c$it","do":"skip"}""" }
                """{"commands":[$cmds],"settings":{"heartbeatMs":1,"retryMs":1}}"""
            }.toByteArray()
            call.sendResponseHeaders(200, json.size.toLong())
            call.responseBody.use { it.write(json) }
        }
        val server = HttpServer("http://127.0.0.1:${socket.address.port}", "1") { it() }
        try {
            val nextAns = await { server.next(null, 0, false, it) } as Answer.Given<Next>
            val ready = nextAns.value as Next.Ready
            val s = checkNotNull(nextAns.settings)
            for (text in listOf(ready.play.show, s.greeting, s.signature)) {
                assertTrue("text length must be capped: ${text.length}", text.length <= 200)
                assertFalse("no control chars allowed", text.any { Character.isISOControl(it) })
                assertFalse("no BiDi/format chars allowed", text.any { Character.getType(it) == Character.FORMAT.toInt() })
                assertFalse("no ANSI escape allowed", '\u001b' in text)
            }
            assertTrue("heartbeatMs must be >= 1000, was ${s.heartbeatMs}", s.heartbeatMs >= 1_000)
            assertTrue("retryMs must be >= 1000, was ${s.retryMs}", s.retryMs >= 1_000)
            assertTrue("stallMs must be >= 1000, was ${s.stallMs}", s.stallMs >= 1_000)
            assertTrue("upNextMs must be <= 3_600_000, was ${s.upNextMs}", s.upNextMs <= 3_600_000)
            assertTrue("welcomeMs must be <= 3_600_000, was ${s.welcomeMs}", s.welcomeMs <= 3_600_000)

            val beatAns = await {
                server.heartbeat(Heartbeat("p1", "playing", 0, null, null, emptyList()), it)
            } as Answer.Given<List<Command>>
            assertTrue("commands per heartbeat must be bounded, was ${beatAns.value.size}", beatAns.value.size <= 32)
        } finally {
            server.close()
        }
    }

    @Test
    fun `Hub key in video address does not leak in HubStream exceptions or Media3 logs`() {
        val secret = "SUPER_SECRET_HUB_KEY_42"
        val socket = startServer { call ->
            call.sendResponseHeaders(500, -1)
            call.close()
        }
        val stream = HubStream()
        try {
            val err = assertThrows(IOException::class.java) {
                stream.open("http://127.0.0.1:${socket.address.port}/$secret/play/v?x=1", 0, null)
            }
            assertFalse("HubStream error must not contain Hub key", err.message.orEmpty().contains(secret))
        } finally {
            stream.close()
        }

        // Malformed URL with secret in path must also not echo the secret.
        val bad = assertThrows(HubStream.Lost::class.java) {
            stream.open("file:///$secret/play/v", 0, null)
        }
        assertFalse("HubStream.Lost must not contain Hub key", bad.message.orEmpty().contains(secret))

        // Media3 logger and crash/error redaction must strip the Hub key from messages and causes.
        val logged = mutableListOf<String>()
        MediaLog.setLogger(safeMedia3Logger { _, _, msg -> logged += msg })
        try {
            val cause = IOException("failed at http://192.0.2.1:1337/$secret/play/v?token=$secret")
            MediaLog.e("ExoPlayerImplInternal", "Playback error for http://192.0.2.1:1337/$secret/play/v", cause)
            assertTrue("expected Media3 log capture", logged.isNotEmpty())
            assertFalse("Media3 log must not contain Hub key: $logged", logged.joinToString("\n").contains(secret))
            assertTrue("host should stay for debugging: $logged", logged.joinToString("\n").contains("http://192.0.2.1:1337/<redacted>"))
            assertFalse("redactError must strip Hub key", redactError(cause).contains(secret))
        } finally {
            MediaLog.setLogger(MediaLog.Logger.DEFAULT)
        }
    }

    @Test
    fun `install sh verifies serial before touching TV, locks key permissions, hides password, validates components, and undoes cleanly`() {
        val tvDir = File(".").canonicalFile
        val installScript = File(tvDir, "install.sh")
        assertTrue("install.sh must exist at ${installScript.path}", installScript.isFile)

        // Build a self-contained sandbox copy of install.sh + fake env/adb/keytool/gradlew in tmp.
        val work = tmp.newFolder("work")
        val confDir = tmp.newFolder("conf")
        val adbLog = File(work, "adb.log")
        val gradlewEnvLog = File(work, "gradlew.env")
        val gradlewArgsLog = File(work, "gradlew.args")
        val keytoolUmaskLog = File(work, "keytool.umask")

        installScript.copyTo(File(work, "install.sh"))
        File(work, "install.sh").setExecutable(true)

        // Fake env.sh pointing JAVA_HOME and ANDROID_HOME at our sandbox.
        val fakeJdk = File(work, "jdk").apply { File(this, "bin").mkdirs() }
        val fakeSdk = File(work, "sdk").apply { File(this, "platform-tools").mkdirs() }
        File(work, "env.sh").writeText(
            """
            export JAVA_HOME="${fakeJdk.path}"
            export ANDROID_HOME="${fakeSdk.path}"
            """.trimIndent() + "\n",
        )

        // Fake keytool: records umask and creates keystore file.
        val fakeKeytool = File(fakeJdk, "bin/keytool")
        fakeKeytool.writeText(
            """
            #!/usr/bin/env bash
            umask > "${keytoolUmaskLog.path}"
            while [ ${'$'}# -gt 0 ]; do
              if [ "${'$'}1" = "-keystore" ]; then KS="${'$'}2"; shift 2; continue; fi
              shift
            done
            printf 'fake-p12' > "${'$'}KS"
            """.trimIndent() + "\n",
        )
        fakeKeytool.setExecutable(true)

        // Fake gradlew: records args and env (to check password is not in argv or env) and creates dummy APK.
        val fakeGradlew = File(work, "gradlew")
        fakeGradlew.writeText(
            """
            #!/usr/bin/env bash
            printf '%s\n' "${'$'}@" > "${gradlewArgsLog.path}"
            env > "${gradlewEnvLog.path}"
            mkdir -p build/outputs/apk/release
            printf 'fake-apk' > build/outputs/apk/release/gramtv-release.apk
            """.trimIndent() + "\n",
        )
        fakeGradlew.setExecutable(true)

        // Fake adb controlled by env vars FAKE_SERIAL and FAKE_HOME_NOW.
        val fakeAdb = File(fakeSdk, "platform-tools/adb")
        fakeAdb.writeText(
            """
            #!/usr/bin/env bash
            printf '%s\n' "${'$'}*" >> "${adbLog.path}"
            case "${'$'}*" in
              *"getprop ro.serialno"*)
                printf '%s\r\n' "${'$'}{FAKE_SERIAL:-GOODSERIAL}"
                ;;
              *"resolve-activity"*)
                printf 'priority=0\r\n%s\r\n' "${'$'}{FAKE_HOME_NOW:-com.stock.home/.Main}"
                ;;
              *)
                printf 'Success\r\n'
                ;;
            esac
            """.trimIndent() + "\n",
        )
        fakeAdb.setExecutable(true)

        File(confDir, "tv.conf").writeText("server=http://192.0.2.1:1350\ntv=192.0.2.2:5555\nserial=GOODSERIAL\n")

        fun runInstall(vararg args: String, extraEnv: Map<String, String> = emptyMap()): Pair<Int, String> {
            adbLog.writeText("")
            val pb = ProcessBuilder(listOf("bash", File(work, "install.sh").path) + args)
                .directory(work)
                .redirectErrorStream(true)
            pb.environment()["GRAMTV_CONFIG"] = confDir.path
            pb.environment().putAll(extraEnv)
            val proc = pb.start()
            val out = proc.inputStream.readBytes().decodeToString()
            assertTrue("install.sh timed out", proc.waitFor(15, TimeUnit.SECONDS))
            return proc.exitValue() to out
        }

        // 1. Wrong serial: must fail and never run mutating adb commands.
        val (badCode, _) = runInstall(extraEnv = mapOf("FAKE_SERIAL" to "WRONGSERIAL"))
        assertNotEquals("wrong serial must fail", 0, badCode)
        val badAdb = adbLog.readText()
        assertFalse("must not install on wrong serial: $badAdb", badAdb.contains("install -r"))
        assertFalse("must not change settings on wrong serial: $badAdb", badAdb.contains("settings put"))

        // Check signing key & password rights and umask during key creation, and no password in argv/env.
        val keyFile = File(confDir, "signing.p12")
        val passFile = File(confDir, "signing.password")
        assertTrue(keyFile.isFile)
        assertTrue(passFile.isFile)
        val pw = passFile.readText().trim()
        assertTrue(pw.isNotEmpty())
        assertEquals("keytool must run under umask 0077", "0077", keytoolUmaskLog.readText().trim())
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(keyFile.toPath())))
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(passFile.toPath())))
        assertFalse("password must not appear in gradlew args", gradlewArgsLog.readText().contains(pw))
        assertFalse("password must not appear in gradlew env", gradlewEnvLog.readText().contains(pw))

        // 2. Existing world-readable key/password must be tightened to 0600 on run.
        Files.setPosixFilePermissions(keyFile.toPath(), PosixFilePermissions.fromString("rw-r--r--"))
        Files.setPosixFilePermissions(passFile.toPath(), PosixFilePermissions.fromString("rw-r--r--"))
        val (okCode, okOut) = runInstall()
        assertEquals("normal install must succeed: $okOut", 0, okCode)
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(keyFile.toPath())))
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(passFile.toPath())))

        // 3. --home must reject shell metacharacters from resolve-activity.
        val (injCode, _) = runInstall("--home", extraEnv = mapOf("FAKE_HOME_NOW" to "com.evil/Main;id"))
        assertNotEquals("shell injection in home_now must fail", 0, injCode)
        assertFalse("must not pass injected string to pm disable-user", adbLog.readText().contains(";id"))

        // 4. --undo-home must reject poisoned home-before AND must undo hide_error_dialogs + SYSTEM_ALERT_WINDOW.
        File(confDir, "home-before").writeText("com.evil/Main;id\n")
        val (poisonCode, _) = runInstall("--undo-home")
        assertNotEquals("poisoned home-before must fail", 0, poisonCode)
        assertFalse("must not pass poisoned component to pm enable", adbLog.readText().contains(";id"))

        File(confDir, "home-before").writeText("com.stock.home/.Main") // no trailing newline on purpose
        val (undoCode, undoOut) = runInstall("--undo-home", extraEnv = mapOf("FAKE_HOME_NOW" to "com.stock.home/.Main"))
        assertEquals("undo-home must succeed: $undoOut", 0, undoCode)
        val undoAdb = adbLog.readText()
        assertTrue("undo-home must re-enable launcher: $undoAdb", undoAdb.contains("pm enable --user 0 com.stock.home"))
        assertTrue("undo-home must restore home activity: $undoAdb", undoAdb.contains("set-home-activity com.stock.home/.Main"))
        assertTrue("undo-home must delete hide_error_dialogs: $undoAdb", undoAdb.contains("settings delete global hide_error_dialogs"))
        assertTrue("undo-home must reset SYSTEM_ALERT_WINDOW: $undoAdb", undoAdb.contains("appops set gramtv.tv SYSTEM_ALERT_WINDOW default"))
    }
}
