FROM mcr.microsoft.com/devcontainers/javascript-node:22-bookworm

# ffmpeg is needed by the server to extract waveform peaks; git-lfs for the test fixtures
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg git-lfs \
 && rm -rf /var/lib/apt/lists/*
