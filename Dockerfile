FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci
COPY index.html Logo.png AR.png tsconfig*.json vite.config.ts eslint.config.js ./
COPY src ./src
COPY catalog ./catalog
COPY shared ./shared

ARG VITE_SUPABASE_URL
# This value is public and is bundled into browser assets by Vite.
ARG SUPABASE_BROWSER_PUBLISHABLE
ARG VITE_API_URL=/api/v1

RUN PUBLISHABLE_KEY="$SUPABASE_BROWSER_PUBLISHABLE" && \
    case "$PUBLISHABLE_KEY" in \
      sb_publishable_?*) ;; \
      *) echo "Set SUPABASE_BROWSER_PUBLISHABLE or VITE_SUPABASE_PUBLISHABLE_KEY to a Supabase publishable value" >&2; exit 1 ;; \
    esac && \
    VITE_SUPABASE_URL="$VITE_SUPABASE_URL" \
    VITE_SUPABASE_PUBLISHABLE_KEY="$PUBLISHABLE_KEY" \
    VITE_API_URL="$VITE_API_URL" npm run build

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
COPY shared ./shared
COPY scripts/run-api.mjs scripts/hosted-collector.mjs scripts/attendance-collector.mjs scripts/attendance-recovery.mjs scripts/rs9n-profile-sync.mjs scripts/rs9n-protocol.mjs ./scripts/
COPY --from=build /app/dist ./dist

USER node
EXPOSE 10000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/v1/health/live" || exit 1

CMD ["npm", "start"]
