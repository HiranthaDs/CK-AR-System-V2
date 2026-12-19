FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci
COPY index.html Logo.png tsconfig*.json vite.config.ts eslint.config.js ./
COPY src ./src

ARG VITE_SUPABASE_URL
# This value is public and is bundled into browser assets by Vite.
ARG SUPABASE_BROWSER_PUBLISHABLE
ARG VITE_API_URL=/api/v1

RUN case "$SUPABASE_BROWSER_PUBLISHABLE" in \
      sb_publishable_?*) ;; \
      *) echo "SUPABASE_BROWSER_PUBLISHABLE must contain a Supabase publishable value" >&2; exit 1 ;; \
    esac && \
    VITE_SUPABASE_PUBLISHABLE_KEY="$SUPABASE_BROWSER_PUBLISHABLE" npm run build

FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    APP_ENV=production \
    APP_HOST=0.0.0.0 \
    PORT=10000 \
    STATIC_DIR=/app/dist

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY scripts/run-api.mjs scripts/hosted-collector.mjs scripts/attendance-collector.mjs scripts/rs9n-profile-sync.mjs scripts/rs9n-protocol.mjs ./scripts/
COPY --from=build /app/dist ./dist

USER node
EXPOSE 10000

CMD ["npm", "start"]
