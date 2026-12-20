#!/bin/bash
# convert.sh <transparent.webm from VEED> <HeyGen mp4 (its audio is in sync)> <out.webm>
# Shrinks to TV size, keeps the alpha channel (VP9), and takes the sound from the HeyGen render.
set -e
ffmpeg -y -loglevel error -c:v libvpx-vp9 -i "$1" -i "$2" -map 0:v:0 -map 1:a:0 \
  -vf "scale=816:-2" -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 34 -row-mt 1 -deadline good -cpu-used 4 \
  -auto-alt-ref 0 -c:a libopus -b:a 128k -shortest "$3"
