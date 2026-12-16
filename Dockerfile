# syntax=docker/dockerfile:1

# Every stage installs from package-lock.json with `npm ci`, so the Pi gets
# exactly the versions that were tested, not whatever is newest on the day
# it rebuilds. The repo is an npm workspace (root + client + server), so the
# lockfile lives at the root and each stage copies the three package.json
# files next to it.

# ---------------------------------------------------------------------------
# Stage 1: build the React/Vite frontend into static assets.
# ---------------------------------------------------------------------------
FROM node:22-slim AS client-build
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/
RUN npm ci --workspace client --include-workspace-root=false
COPY client/ ./client/
RUN npm run build --workspace client

# ---------------------------------------------------------------------------
# Stage 2: install server dependencies. Isolated in its own stage so the
# build toolchain needed to compile the native SQLCipher module (only
# required if no prebuilt binary matches this platform/arch) never ends up
# in the final image.
# ---------------------------------------------------------------------------
FROM node:22-slim AS server-deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/
RUN npm ci --workspace server --include-workspace-root=false --omit=dev \
    && mkdir -p server/node_modules

# ---------------------------------------------------------------------------
# Stage 3: the actual runtime image — one process, one port.
# ---------------------------------------------------------------------------
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# npm hoists most packages to /app/node_modules; Node finds them there
# from /app/server/src.
COPY --from=server-deps /app/node_modules ./node_modules
COPY --from=server-deps /app/server/node_modules ./server/node_modules
COPY server/ ./server/
COPY --from=client-build /app/client/dist ./client/dist

# /data is where the encrypted SQLite file lives — mount this as a volume.
RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 3000

# Which commit this image was built from, shown at the bottom of the Review
# tab. scripts/deploy.sh passes it in (set last so it
# never invalidates the cached layers above); a plain build just says "unknown".
ARG INTRAY_VERSION=unknown
ENV INTRAY_VERSION=$INTRAY_VERSION
CMD ["node", "server/src/index.js"]
