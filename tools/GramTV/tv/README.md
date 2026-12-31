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

It also changes two settings of the TV. No "app has stopped" window ever shows; `adb shell settings delete global hide_error_dialogs` undoes that. And GramTV may be shown over other apps, which it needs only to come back to the front when the TV is turned off; `adb shell appops set gramtv.tv SYSTEM_ALERT_WINDOW default` undoes that.

## Make it the TV's home screen

```bash
tools/GramTV/tv/install.sh --home         # installs, and GramTV is what the TV shows from now on
tools/GramTV/tv/install.sh --undo-home    # gives the home screen back; GramTV stays installed
```

Then turning the TV on leads to GramTV, whatever was open when it was turned off, and so does the Home button. The script says what was the home screen before and keeps it in `~/.config/gramtv/home-before`. Many TVs insist on their own home screen; that one is then switched off, and `--undo-home` switches it on again.

On the remote only **Volume** and **Power** still do something. **Hold Back for 5 seconds**, and press nothing else meanwhile, to open the maintenance menu: Reload Schedule, Open Android Settings, Cancel. It closes by itself after a minute.

### What to check on the real TV, once

`adb shell` is what these commands begin with; `adb connect <the TV's address>:5555` comes before the first one.

1. **Turn it off and on, once with Android's settings open, and once pull the plug.** Each time it has to come back to GramTV by itself.
2. **Hold Back for 5 seconds.** If no menu opens, the remote does not send one steady press: `adb shell getevent -l` shows what it sends. One `DOWN` and, on letting go, one `UP` is right.
3. **Press every button while an episode plays**, and hold Back and Down together, which some TVs take as the switch for reading aloud. Only volume, mute and power may do anything. Android and the TV's maker keep some buttons for themselves, and no app can stop those; the app they open has to be switched off:

   | | |
   |---|---|
   | Which app is it? While it is open | `adb shell "dumpsys window \| grep mCurrentFocus"`: the name before the `/` |
   | Switch it off | `adb shell pm disable-user --user 0 <name>` |
   | Switch it on again | `adb shell pm enable --user 0 <name>` |
   | The Assistant (microphone button) | `com.google.android.katniss` |
   | The notifications | `com.google.android.tvrecommendations` |
   | Live TV, guide and recordings | `com.google.android.tv` |
   | Netflix and other buttons with a name | the app of that name; when it is not on the TV, the button does nothing |

   Never switch off `com.android.tv.settings` or `com.android.systemui`.
4. **Does the TV turn itself off?** An app cannot prevent two kinds of sleep timer:
   - Android's own: `adb shell settings get secure attentive_timeout`. `null` or `-1` is right. Any other number is the time without a button press, in milliseconds, after which the TV sleeps. Off: `adb shell settings put secure attentive_timeout -1`. On again: the same with the old number.
   - The maker's: hold Back, Open Android Settings, and look for words like Sleep Timer, Auto Power Off, Energy Saver or No Signal Standby, under System, Timers or Power. All of them off.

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
| `Menu.kt` | The remote, and the maintenance menu. |
| `CardView.kt`, `MenuView.kt`, `Look.kt` | The card and the menu, and the look they share. |
| `MainActivity.kt` | The one screen. |

Things that are so on purpose:

- **No redirect is followed.** In the middle of a video the Hub only redirects to another copy, from its start, or to a video that says nothing plays.
- **It never gives up on a connection by itself.** It asks again while the buffer plays on, and the controller alone ends an episode, when its picture stood still for `stallMs`. A read waits 60 seconds, as the Hub mends breaks of up to 45.
- **Its own position is the last picture shown**, not the player's clock: that runs on when a file is cut short.
- **The buffer** is half of the app's memory, at most 128 MB: more than a minute and a half at 10 Mbit/s.
- **The next episode opens paused, behind the card, on its first picture.** So there is no gap when the card goes. It is never loaded while another one still plays, as its faults would break that one off. With a break of 0 there is therefore a gap of about half a second.
- **The server's subtitle is not given to ExoPlayer.** There, a file that does not load stops the picture, and one that never ends keeps the episode from ending.
- **English sound**, never a commentary or a description for the blind while there is another. Media3 cannot tell a Matroska track without a language from an English one, so a foreign track with neither language nor name can pass as English.
- After three episodes in a row without a picture it waits `retryMs` before it asks for more, so a fault of the TV does not eat up a whole show.
- When it crashes, it opens itself again.
- **It is always opened as the home screen**, by `install.sh` and after a crash too. Opened in another way, Android keeps it apart, and the Home button would open a second one: the episode would break off.
- **The Home button never reaches the app as a key.** It comes as a new intent with a short pause, which changes nothing while an episode plays. So playing begins and ends in `onStart` and `onStop`, never in `onResume` and `onPause`.
- **While the menu is open the episode waits and none begins**, but the countdown of a card goes on. From Android's settings the episode goes on where it was, unless they covered the whole screen: then it is as if the TV had been off.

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

In an emulator with Android TV 11 (`system-images;android-30;android-tv;x86`), `adb reverse tcp:1350 tcp:1350` lets the app reach it. Build for it with `. ./env.sh; GRAMTV_ABI=x86 GRAMTV_SERVER=http://127.0.0.1:1350 ./gradlew assembleRelease`. `python3 try/remote.py emulator-5554 back:5.5 up ok` is a remote control for it, whose buttons can be held and pressed together, which `adb shell input` cannot do. The emulator's sound card is a poor clock: on a busy computer, episodes there run too fast.
