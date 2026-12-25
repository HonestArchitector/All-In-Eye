# Base image tags should be pinned to immutable @sha256 digests in CI/release builds (e.g. via Renovate or Dependabot).
# Stage 1: Build the React/TypeScript web UI directly into backend/internal/api/dist
FROM node:26-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Build the single static Go binary with embedded web UI
FROM golang:1.24-alpine AS go-builder
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
COPY --from=web-builder /src/backend/internal/api/dist ./internal/api/dist
ARG GO_BUILD_TAGS=""
RUN CGO_ENABLED=0 GOOS=linux go build -tags "${GO_BUILD_TAGS}" -trimpath -ldflags="-s -w" -o /out/aine ./cmd/aine

# Stage 3: Minimal hardened non-root runtime image
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata \
 && addgroup -S -g 10001 aine \
 && adduser -S -u 10001 -G aine -h /app -s /sbin/nologin aine \
 && mkdir -p /app /data \
 && chown -R 10001:10001 /app /data

WORKDIR /app
COPY --from=go-builder --chown=10001:10001 /out/aine /app/aine

USER 10001:10001
VOLUME ["/data"]
ENV AINE_ADDR=":8080"
ENV AINE_GRPC_ADDR=":4317"
ENV AINE_DB="/data/aine.db"
EXPOSE 8080 4317

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

ENTRYPOINT ["/app/aine"]
