#!/bin/sh
# Regenerates the VR180 fixtures in test/fixtures/media (stored in Git LFS):
#   vr-grid_180_LR.mp4 / vr-grid_180_TB.mp4   side-by-side / top-bottom VR180, 60 s, with audio
#   <name>.funscript                          a simple stroke track
#   <name>.trickplay/320 - 10x10/0.jpg        Jellyfin-style trickplay tiles (10 s interval)
#
# Each eye is a 180° equirectangular test pattern: a 15° grid, a red equator/meridian cross,
# and a big "LEFT"/"RIGHT" label (the right eye is hue-shifted), so a correct reprojection
# shows straight-looking lines in the centre, curved ones at the edges, and only "LEFT".
# Usage: test/fixtures/generate-vr180.sh   (needs ffmpeg with libx264 and drawtext)
set -eu
cd "$(dirname "$0")/media"

EYE=640
DUR=30
INTERVAL=10

eye() { # $1 = label, $2 = extra filter
  printf 'testsrc2=s=%dx%d:r=20:d=%d,%sdrawgrid=w=%s:h=%s:t=2:c=white@0.7,drawbox=x=0:y=ih/2-2:w=iw:h=4:c=red:t=fill,drawbox=x=iw/2-2:y=0:w=4:h=ih:c=red:t=fill,drawtext=font=Mono:text=%s:fontsize=96:fontcolor=white:borderw=4:x=(w-tw)/2:y=h/2-th-40' \
    "$EYE" "$EYE" "$DUR" "$2" "$(echo "$EYE/12" | bc -l)" "$(echo "$EYE/12" | bc -l)" "$1"
}

make() { # $1 = name, $2 = stack filter (hstack / vstack), $3 = trickplay thumb height
  name=$1
  ffmpeg -y -v error \
    -f lavfi -i "$(eye LEFT '')" \
    -f lavfi -i "$(eye RIGHT 'hue=h=180,')" \
    -f lavfi -i "sine=f=220:beep_factor=4:d=$DUR" \
    -filter_complex "[0][1]$2[v]" -map '[v]' -map 2 \
    -c:v libx264 -preset slow -crf 40 -pix_fmt yuv420p -c:a aac -b:a 48k -movflags +faststart \
    "$name.mp4"
  dir="$name.trickplay/320 - 10x10"
  rm -rf "$name.trickplay" && mkdir -p "$dir"
  ffmpeg -y -v error -i "$name.mp4" -vf "fps=1/$INTERVAL,scale=320:$3,tile=10x10" -frames:v 1 -q:v 4 "$dir/0.jpg"
  # 1 s strokes between 10 and 90
  actions=$(i=0; while [ $i -le $DUR ]; do
    pos=$(( i % 2 == 0 ? 10 : 90 )); printf '%s{"at":%d,"pos":%d}' "$([ $i -gt 0 ] && echo ,)" $((i * 1000)) $pos; i=$((i + 1)); done)
  printf '{"version":"1.0","inverted":false,"range":100,"actions":[%s]}\n' "$actions" > "$name.funscript"
}

make vr-grid_180_LR hstack 160
make vr-grid_180_TB vstack 640
