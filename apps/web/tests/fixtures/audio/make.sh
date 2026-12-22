#!/usr/bin/env bash
# Generate audio fixtures for the range-based media probe tests (plan Task 6 / Addendum A5).
# Requires ffmpeg on PATH. Run from anywhere: bash make.sh
# Files are committed so tests never re-run ffmpeg.
set -euo pipefail
cd "$(dirname "$0")"

SINE='sine=frequency=440:duration=180'

# chapters.m4b: AAC in MP4 with 3 embedded chapters. No +faststart, so moov
# sits at the END of the file — that is what forces the probe to seek.
ffmpeg -y -f lavfi -i "$SINE" -i chapters.txt \
  -map 0:a -map_metadata 1 -map_chapters 1 \
  -c:a aac -b:a 96k -f mp4 chapters.m4b

# no-chapters.m4b: same container, no chapters.
ffmpeg -y -f lavfi -i "$SINE" \
  -c:a aac -b:a 96k -f mp4 no-chapters.m4b

# vbr-xing.mp3: VBR with a Xing/Info header (duration is in the header).
# -q:a 0 keeps the file above the 1.5 MB fixture minimum.
ffmpeg -y -f lavfi -i "$SINE" \
  -c:a libmp3lame -q:a 0 vbr-xing.mp3

# cbr-no-xing.mp3: CBR without a Xing header — duration must be estimated
# from the first frame header: (size - id3Size) * 8 / bitrate.
ffmpeg -y -f lavfi -i "$SINE" \
  -c:a libmp3lame -b:a 128k -write_xing 0 cbr-no-xing.mp3

# id3-chap.mp3: CBR with ID3v2 CHAP chapter frames.
ffmpeg -y -f lavfi -i "$SINE" -i chapters.txt \
  -map 0:a -map_metadata 1 -map_chapters 1 \
  -c:a libmp3lame -b:a 128k -id3v2_version 3 id3-chap.mp3

# garbage.m4b: random bytes that are not a valid media file.
head -c 1048576 /dev/urandom > garbage.m4b

ls -l chapters.m4b no-chapters.m4b vbr-xing.mp3 cbr-no-xing.mp3 id3-chap.mp3 garbage.m4b