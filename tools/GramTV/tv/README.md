# GramTV on the TV

The Android TV app. It plays what the schedule server says, one episode after the other, and shows a card before and between them. It decides nothing about the schedule. How the two talk is in [../API.md](../API.md).

It is made for one home and its Android 11 TV with a 32-bit ARM processor. **Its APK is never published**: the sound decoder in it is GPL-3.0, and the address of the server at home is built into it.

## Put it on the TV

Once, on the computer that installs:

1. Java 21 (a JDK) and Android's [command-line tools](https://developer.android.com/tools/sdkmanager), unpacked so that `~/Android/Sdk/cmdline-tools/latest/bin` is there. Then `sdkmanager --licenses` and `sdkmanager platform-tools`. The build gets the rest itself.
2. On the TV: Settings, Device Preferences, About, press **Build** seven times; then allow **USB debugging** (or **Wireless debugging**) under Developer options.
3. `~/.config/gramtv/tv.conf`:

   ```
   server=http://192.0.2.1:1350
   tv=192.0.2.2:5555
   serial=<what `adb shell getprop ro.serialno` says on this TV>
   ```

Then, now and for every new version:

```bash
tools/GramTV/tv/install.sh
```

It builds the app, does nothing to a device with another serial, installs and starts it.

The first run makes the app's key, `signing.p12` with `signing.password`, in the same folder. **Keep a copy, and give it to every computer that installs.** Android takes an update only with the same key; without it the app has to be removed from the TV first.

It also changes one setting of the TV, so that no "app has stopped" window ever shows. `adb shell settings delete global hide_error_dialogs` undoes that.

## What is in it

| Library | Why it is there |
|---|---|
| `media3-exoplayer` 1.11.2 | Plays the video. |
| `media3-ui` 1.11.2 | Only for `SubtitleView`, which draws subtitles of every kind, and the frame that keeps a picture's shape. The build throws the rest away. |
| `media3-ffmpeg-decoder` 1.9.0+1, by Jellyfin | Sound in DTS and TrueHD, which many TVs cannot decode. An episode without sound is a fault nobody in front of the TV can explain. GPL-3.0. More than half of the APK. |

No AppCompat, Leanback, Material or Compose. The tests use JUnit and `org.json`, which Android has built in.

| Where | What |
|---|---|
| `Controller.kt` | Every rule: what plays, the break, failures, subtitles, commands. Plain Kotlin. |
| `Parts.kt` | What it sees of the world: a player, a server, a screen and a clock. |
| `Subtitles.kt`, `Sound.kt`, `Names.kt` | Which subtitle and which sound, read from the names people gave the tracks. |
| `HttpServer.kt` | The calls of API.md. |
| `TvPlayer.kt`, `HubSource.kt` | ExoPlayer, and how it reads from the Hub. |
| `SideSubtitle.kt` | The server's subtitle. |
| `CardView.kt`, `MainActivity.kt` | The card, and the one screen. |

Things that are so on purpose:

- **No redirect is followed.** In the middle of a video the Hub only redirects to another copy, from its start, or to a video that says nothing plays.
- **It never gives up on a connection by itself.** It asks again while the buffer plays on, and the controller alone ends an episode, when its picture stood still for `stallMs`. A read waits 60 seconds, as the Hub mends breaks of up to 45.
- **Its own position is the last picture shown**, not the player's clock: that runs on when a file is cut short.
- **The buffer** is half of the app's memory, at most 128 MB: more than a minute and a half at 10 Mbit/s.
- **The next episode opens paused, behind the card, on its first picture.** So there is no gap when the card goes.
- **The server's subtitle is not given to ExoPlayer.** There, a file that does not load stops the picture, and one that never ends keeps the episode from ending.
- **English sound**, never a commentary or a description for the blind while there is another. Media3 cannot tell a Matroska track without a language from an English one, so a foreign track with neither language nor name can pass as English.
- After three episodes in a row without a picture it waits `retryMs` before it asks for more, so a fault of the TV does not eat up a whole show.
- When it crashes, it opens itself again.

For the keys and the maintenance menu (#28): `MainActivity` takes no keys yet, and the heartbeat's state is chosen in one place, `beat` in `Controller.kt`.

## Working on it

```bash
bash ../check.sh                             # everything, as GitHub does
. ./env.sh; ./gradlew testDebugUnitTest      # only the tests of this app
```

`ControllerTest` runs the whole of the rules against a player, a server and a clock the test sets (`Home.kt`). `HttpServerTest` makes the real calls over a real connection.

To see it, there is a stand-in of the server and the Hub, with made-up shows and everything that can go wrong:

```bash
try/videos.sh /tmp/videos
python3 try/standin.py /tmp/videos --break 10 harbor.mkv bakery.mkv:stall oldtown.avi::sdh.srt
```

In an emulator with Android TV 11 (`system-images;android-30;android-tv;x86`), `adb reverse tcp:1350 tcp:1350` lets the app reach it. Build for it with `GRAMTV_ABI=x86 GRAMTV_SERVER=http://127.0.0.1:1350 ./gradlew assembleRelease`. The emulator's sound card is a poor clock: on a busy computer, episodes there run too fast.
