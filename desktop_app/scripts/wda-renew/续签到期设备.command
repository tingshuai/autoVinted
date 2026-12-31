#!/bin/zsh
set -eu
cd "${0:A:h}"
exec /usr/bin/env python3 ./renew.py
