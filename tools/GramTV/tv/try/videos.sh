#!/usr/bin/env bash
# Makes short videos to try the TV app with: videos.sh <folder>. Needs ffmpeg. The made-up shows are named on the picture.
set -euo pipefail
mkdir -p "$1"
cd "$1"

subs() { # <file> <first words of each line>
  for i in 0 1 2 3 4 5 6 7 8 9; do
    printf '%d\n00:00:%02d,000 --> 00:00:%02d,800\n%s line %d,\nand a second one below it\n\n' $((i + 1)) $((i * 4)) $((i * 4 + 3)) "$2" $((i + 1))
  done > "$1"
}
subs plain.srt 'Plain English'
subs sdh.srt '[door creaks] SDH'
subs spanish.srt 'Español'
subs forced.srt 'Forced'

video() { # <file> <name on the picture> <size> <the rest for ffmpeg>: 40 seconds with a tone
  local file=$1 name=$2 size=$3
  shift 3
  nice ffmpeg -v error -y \
    -f lavfi -i "testsrc2=size=$size:rate=24:duration=40,drawtext=text='$name  %{pts\\:hms}':fontsize=h/9:x=(w-tw)/2:y=h/8:box=1:boxborderw=20:fontcolor=white:boxcolor=black" \
    -f lavfi -i sine=frequency=330:duration=40 "$@" "$file"
}
h264=(-c:v libx264 -preset ultrafast -b:v 6M -g 48 -pix_fmt yuv420p)

# Every kind of subtitle track. The wrong ones come first and call themselves the default.
video harbor.mkv HARBOR 1920x1080 -i spanish.srt -i forced.srt -i plain.srt -i sdh.srt -map 0 -map 1 -map 2 -map 3 -map 4 -map 5 \
  "${h264[@]}" -c:a aac -c:s srt -metadata:s:s:0 language=spa -disposition:s:0 default -metadata:s:s:1 language=eng -disposition:s:1 forced \
  -metadata:s:s:2 language=eng -metadata:s:s:2 title=English -metadata:s:s:3 language=eng -metadata:s:s:3 title='English (SDH)' &
# Sound the emulator, like many a TV, has no decoder for. A Spanish track without a language stands before the plain English one.
video bakery.mkv BAKERY 1920x1080 -i spanish.srt -i plain.srt -map 0 -map 1 -map 2 -map 3 \
  "${h264[@]}" -c:a dca -strict -2 -ac 6 -ar 48000 -c:s srt -metadata:s:s:0 title=Español -metadata:s:s:1 language=eng &
video lantern.mkv LANTERN 1920x1080 "${h264[@]}" -c:a truehd -strict -2 -ar 48000 &
# An old show: 4:3, AVI, MP3, no subtitles.
video oldtown.avi OLDTOWN 640x480 -c:v mpeg4 -vtag XVID -b:v 1500k -c:a libmp3lame &
video meadow.mp4 MEADOW 1280x720 "${h264[@]}" -c:a aac -movflags +faststart &
# As real copies are: a cover as a second picture, Turkish sound first, then a commentary, then English.
nice ffmpeg -v error -y -f lavfi -i color=red:size=600x900:duration=1:rate=1 -frames:v 1 cover.png
video ferry.mkv FERRY 1920x1080 -f lavfi -i sine=frequency=880:duration=40 -f lavfi -i sine=frequency=1500:duration=40 -i cover.png \
  -map 0 -map 2 -map 3 -map 1 -map 4 "${h264[@]}" -c:v:1 png -disposition:v:1 attached_pic -c:a:0 aac -c:a:1 aac -c:a:2 eac3 -ac:a:2 6 \
  -metadata:s:a:0 language=tur -disposition:a:0 default -metadata:s:a:1 language=eng -metadata:s:a:1 title=Commentary \
  -metadata:s:a:2 language=eng &
# AV1, which not every TV knows.
video attic.mkv ATTIC 1280x720 -c:v libsvtav1 -preset 12 -b:v 2M -c:a flac &
wait
# Cut off: the file says 40 seconds and holds about 24 of them. In lost.mkv the index was in the part that is missing.
nice ffmpeg -v error -y -i harbor.mkv -map 0 -c copy -reserve_index_space 50k whole.mkv
head -c $(($(stat -c %s whole.mkv) * 6 / 10)) whole.mkv > cut.mkv
head -c $(($(stat -c %s harbor.mkv) * 6 / 10)) harbor.mkv > lost.mkv
ls -la
