# wallet-api image (CAP-9): one image, three entry points, chosen by the
# container command: dist/main.js (api), dist/worker.js (worker) and
# dist/migrate.js (the migration Job). Built from the repo root:
#   docker build -f apps/wallet-api/Dockerfile -t wallet-api:<git sha> .

FROM node:26-trixie-slim AS build
# Node 26 no longer bundles corepack; pin pnpm to the root packageManager.
RUN npm install --global pnpm@10.33.0
WORKDIR /repo

# Manifests first, so dependency layers are cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/wallet-api/package.json apps/wallet-api/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "wallet-api..."

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/wallet-api ./apps/wallet-api
RUN pnpm --filter "wallet-api..." run build

# A self-contained copy with production dependencies only. `--legacy`: this
# workspace does not set inject-workspace-packages. The app's own dist/ is
# gitignored, so it is copied explicitly.
RUN pnpm --filter wallet-api deploy --prod --legacy /out \
  && rm -rf /out/dist && cp -r apps/wallet-api/dist /out/dist

FROM node:26-trixie-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
# The node image's unprivileged user (uid 1000); the files stay root-owned.
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
