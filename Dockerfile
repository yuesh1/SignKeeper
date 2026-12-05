# ---- Build Stage ----
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json tsconfig.json ./
RUN npm ci

COPY src ./src
RUN npm run build

# ---- Runtime Stage ----
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3080
ENV DATA_DIR=/app/data
ENV TZ=Asia/Shanghai

RUN addgroup -S signkeeper && adduser -S signkeeper -G signkeeper

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY public ./public

RUN mkdir -p /app/data && chown -R signkeeper:signkeeper /app/data

USER signkeeper

EXPOSE 3080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3080/api/health || exit 1

CMD ["node", "dist/server.js"]
