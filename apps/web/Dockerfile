# web image (CAP-9): the Vite build served by unprivileged nginx on 8080.
# Built from the repo root:
#   docker build -f apps/web/Dockerfile -t web:<git sha> .

FROM node:26-trixie-slim AS build
# Node 26 no longer bundles corepack; pin pnpm to the root packageManager.
RUN npm install --global pnpm@10.33.0
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "web..."

COPY tsconfig.base.json ./
COPY apps/web ./apps/web
RUN pnpm --filter web run build

FROM nginxinc/nginx-unprivileged:1.30-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
# The base image already runs as the unprivileged nginx user (uid 101).
EXPOSE 8080
