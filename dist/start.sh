#!/bin/sh
# Start dnaie Notes (Linux, macOS). Code by JustSimplyDnaie (https://dnaie.com). SPDX-License-Identifier: Apache-2.0
cd "$(dirname "$0")" || exit 1
NODE="${NODE:-node}"
[ -x ./node/bin/node ] && NODE=./node/bin/node
exec "$NODE" app/launcher.mjs "$@"
