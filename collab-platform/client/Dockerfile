# The website and the reverse proxy in one image. Build it from the repository's root:
#   docker build -f collab-platform/client/Dockerfile --build-arg VITE_SERVER_URL=https://api.example.com .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY collab-platform/client/package.json collab-platform/client/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY collab-platform/client/ ./
# The API's address becomes part of the files (and of their Content-Security-Policy)
ARG VITE_SERVER_URL
RUN test -n "$VITE_SERVER_URL" && npm run build && npm run check-bundle

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
