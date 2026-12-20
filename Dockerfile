FROM node:24-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/bookings/package.json ./packages/bookings/package.json
ENV HUSKY=0
RUN npm ci

COPY . .

ARG RENDER_GIT_COMMIT
ARG GIT_COMMIT
ENV RENDER_GIT_COMMIT=${RENDER_GIT_COMMIT}
ENV GIT_COMMIT=${GIT_COMMIT}

RUN npm run build
RUN npm prune --omit=dev

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV PORT=10000
WORKDIR /app

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/packages/bookings/package.json ./packages/bookings/package.json
COPY --from=build --chown=node:node /app/packages/bookings/dist ./packages/bookings/dist
COPY --from=build --chown=node:node /app/database/migrations ./database/migrations
COPY --from=build --chown=node:node /app/database/index-operations ./database/index-operations
COPY --from=build --chown=node:node /app/scripts/start-app.mjs ./scripts/start-app.mjs

USER node

EXPOSE 10000
ENTRYPOINT ["node", "scripts/start-app.mjs"]
