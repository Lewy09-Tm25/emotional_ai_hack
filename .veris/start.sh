#!/bin/bash
set -e

echo "Starting Redis..."
redis-server --daemonize yes --maxmemory 128mb --maxmemory-policy allkeys-lru
until redis-cli ping 2>/dev/null | grep -q PONG; do sleep 0.5; done
echo "Redis ready"

cd /agent
echo "Starting Maya pre-triage API on port ${PORT:-8787}..."
exec node dist-server/index.js
