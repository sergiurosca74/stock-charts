#!/bin/sh
# Give css/js a new ?v= stamp in index.html so browsers load the new files on a normal refresh.
cd "$(dirname "$0")/.." && v=$(date -u +%Y%m%d%H%M%S) && sed -i -E "s/\?v=[0-9a-z]+/?v=$v/g" index.html && echo "version $v"
