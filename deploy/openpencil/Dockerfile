# OpenPencil (https://github.com/open-pencil/open-pencil, MIT), built from a pinned release:
#   --target engine  internal service running OpenPencil's editor tools headless on design files
#                    (the workspace's design_* agent tools); never published on a port
#   (default)        the browser editor as static files on its own origin (design.<domain>), framed by
#                    the workspace through @open-pencil/embed (?embedder=<workspace origin>)
FROM oven/bun:1.5.0 AS build
ARG OPENPENCIL_REF=v0.19.0
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl build-essential python3 && rm -rf /var/lib/apt/lists/*
# The HTML engine compiles from Rust to WebAssembly; rustup installs the repo's pinned toolchain
# (rust-toolchain.toml) on first use.
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
# Real Node for the Vite builds the package scripts start (`vite` declares `#!/usr/bin/env node`;
# under Bun's own node shim its config loader fails).
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none
RUN git clone --depth 1 --branch "$OPENPENCIL_REF" https://github.com/open-pencil/open-pencil.git /src
WORKDIR /src
# Embedded, the editor opens each file the page hands it in a new tab; the workspace hands it the
# file again whenever the agent changes it, so replace the previous tab instead.
COPY embed-replace.patch /tmp/embed-replace.patch
RUN git apply /tmp/embed-replace.patch
RUN bun install
# `bun run build` also lints; the packages + the Vite app are what the editor needs.
RUN bun run build:packages && bunx vite build
# Compiler output the running engine doesn't need.
RUN rm -rf /src/target /src/crates/*/target /src/packages/*/crate/target

# Without the Rust toolchain: only the built tree and its dependencies.
FROM oven/bun:1.5.0 AS engine
COPY --from=build /src /src
COPY engine.ts /engine/engine.ts
ENV PORT=8090
EXPOSE 8090
CMD ["bun", "/engine/engine.ts"]

FROM caddy:2-alpine AS editor
COPY --from=build /src/dist /srv
COPY Caddyfile /etc/caddy/Caddyfile
