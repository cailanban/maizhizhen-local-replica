#!/bin/bash
cd "$(dirname "$0")"
# 1) 启动真实 YOLO 推理服务（Python + ultralytics，MPS 加速）
if ! lsof -nP -iTCP:4180 -sTCP:LISTEN >/dev/null 2>&1; then
  /usr/bin/python3 -u inference/serve.py > inference/serve.log 2>&1 &
fi
# 2) 启动平台后端（Node）
PORT="${PORT:-4173}" NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem node server.mjs
