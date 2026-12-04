#!/bin/zsh
cd -- "${0:A:h:h}" || exit 1
node scripts/admin-workspace-worker.mjs watch
read "?창을 닫으려면 Enter를 누르세요."
