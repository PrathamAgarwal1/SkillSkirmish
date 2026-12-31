# The API, in browser mode (users' code runs in their own browsers). Build it from this folder:
#   docker build -t skillskirmish-server .
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
# Without install scripts: they would only build mediasoup's worker, which peer-to-peer calls don't need
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=5000 SANDBOX_DRIVER=browser PROJECTS_DIR=/data/projects DEPLOY_DIR=/data/deployments
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
# The code itself stays read-only for the server; it only writes in these folders
RUN mkdir -p /data/projects /data/deployments temp_uploads && chown -R node:node /data temp_uploads
USER node
EXPOSE 5000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health/ready').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "index.js"]
