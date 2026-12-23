#!/usr/bin/env bash
# Generates small synthetic clips in public/samples so the editor can be tried
# without real footage. Requires ffmpeg.
#
# The 360 scene is a 30-degree grid with a coloured square on each direction:
#   front = red, right = green, back = yellow, left = blue, sky = white, ground = black.
set -euo pipefail
cd "$(dirname "$0")/.."
out=public/samples
mkdir -p "$out"
enc=(-c:v libx264 -preset veryfast -pix_fmt yuv420p -g 30 -c:a aac -b:a 128k -movflags +faststart -loglevel error -y)
box() { echo "drawbox=x=$1-90:y=$2-90:w=180:h=180:c=$3:t=fill"; }

ffmpeg -f lavfi -i "testsrc2=s=2880x1440:r=30:d=8" -f lavfi -i "sine=f=220:d=8" -vf "hue=s=0.35,eq=brightness=-0.15,\
drawgrid=w=iw/12:h=ih/6:t=3:c=white@0.5,\
$(box 1440 720 red),$(box 2160 720 lime),$(box 720 720 blue),$(box 90 720 yellow),$(box 2790 720 yellow),\
drawbox=x=0:y=0:w=iw:h=70:c=white:t=fill,drawbox=x=0:y=ih-70:w=iw:h=70:c=black:t=fill" "${enc[@]}" "$out/esfera-360.mp4"

# The same sphere as two fisheye lenses side by side, like a raw 360 camera file.
ffmpeg -i "$out/esfera-360.mp4" -vf "v360=e:dfisheye:h_fov=190:v_fov=190,scale=2880:1440" "${enc[@]}" -f mp4 "$out/dos-lentes.insv"

ffmpeg -f lavfi -i "smptehdbars=s=1920x1080:r=30:d=6" -f lavfi -i "sine=f=440:d=6" "${enc[@]}" "$out/horizontal.mp4"

# Portrait clip stored sideways with a rotation flag, the way phones record.
ffmpeg -f lavfi -i "testsrc2=s=1080x1920:r=30:d=5" -f lavfi -i "sine=f=660:d=5" -vf "transpose=2" "${enc[@]}" "$out/.sideways.mov"
ffmpeg -display_rotation:v:0 -90 -i "$out/.sideways.mov" -c copy -loglevel error -y "$out/movil-vertical.mov"
rm "$out/.sideways.mov"

printf '["esfera-360.mp4","dos-lentes.insv","horizontal.mp4","movil-vertical.mov"]\n' > "$out/manifest.json"
ls -lh "$out"
