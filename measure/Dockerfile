# syntax=docker/dockerfile:1.7
# Measurement prototype: one stage per tool on the published worker image.
ARG BASE=ghcr.io/jeongjaesoon/werft-worker:v0.6.19
FROM ${BASE} AS base
USER root

FROM base AS fetch-node
ARG TARGETARCH
ADD https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.xz /tmp/node-amd64.tar.xz
ADD https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-arm64.tar.xz /tmp/node-arm64.tar.xz
RUN apt-get update && apt-get install -y --no-install-recommends xz-utils
RUN mkdir -p /out/node && tar -xJf /tmp/node-${TARGETARCH}.tar.xz -C /out/node --strip-components=1 \
  && rm -rf /out/node/CHANGELOG.md /out/node/README.md /out/node/share/doc

FROM base AS fetch-go
ARG TARGETARCH
ADD https://dl.google.com/go/go1.27.5.linux-amd64.tar.gz /tmp/go-amd64.tar.gz
ADD https://dl.google.com/go/go1.27.5.linux-arm64.tar.gz /tmp/go-arm64.tar.gz
RUN mkdir -p /out && tar -xzf /tmp/go-${TARGETARCH}.tar.gz -C /out \
  && rm -rf /out/go/test /out/go/api /out/go/doc

FROM base AS curl
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*
FROM base AS jq
RUN apt-get update && apt-get install -y --no-install-recommends jq && rm -rf /var/lib/apt/lists/*
FROM base AS make
RUN apt-get update && apt-get install -y --no-install-recommends make && rm -rf /var/lib/apt/lists/*
FROM base AS gcc
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
FROM gcc AS gxx
RUN apt-get update && apt-get install -y --no-install-recommends g++ && rm -rf /var/lib/apt/lists/*
FROM base AS pip
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip python3-venv && rm -rf /var/lib/apt/lists/*
FROM gcc AS pydev
RUN apt-get update && apt-get install -y --no-install-recommends python3-dev && rm -rf /var/lib/apt/lists/*
FROM base AS node
COPY --from=fetch-node /out/node/bin /usr/local/bin
COPY --from=fetch-node /out/node/lib/node_modules /usr/local/lib/node_modules
FROM node AS node-headers
COPY --from=fetch-node /out/node/include /usr/local/include
FROM base AS go
COPY --from=fetch-go /out/go /usr/local/go

# What the ticket asks for, one apt layer.
FROM base AS after
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl jq make gcc libc6-dev g++ python3-pip python3-venv python3-dev \
  && rm -rf /var/lib/apt/lists/*
COPY --from=fetch-node /out/node/bin /usr/local/bin
COPY --from=fetch-node /out/node/lib/node_modules /usr/local/lib/node_modules
COPY --from=fetch-node /out/node/include /usr/local/include
COPY --from=fetch-go /out/go /usr/local/go
ENV PATH=/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/go/bin:/usr/local/bun-node-fallback-bin
USER 1000:1000
