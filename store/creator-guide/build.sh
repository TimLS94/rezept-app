#!/bin/sh
# Rebuild SpoonDrop-Creator-Guide.pdf from creator-guide.html.
#
# Headless Chrome rather than cupsfilter: cupsfilter ignores CSS, and this
# document is mostly CSS. --no-pdf-header-footer drops Chrome's own date and
# URL strip, which would otherwise print a file:// path across the top of a
# document meant to be sent to other people.
set -e
DIR=$(cd "$(dirname "$0")" && pwd)
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --disable-gpu --no-pdf-header-footer \
  --virtual-time-budget=10000 \
  --print-to-pdf="$DIR/SpoonDrop-Creator-Guide.pdf" \
  "file://$DIR/creator-guide.html" 2>/dev/null
echo "wrote $DIR/SpoonDrop-Creator-Guide.pdf"
