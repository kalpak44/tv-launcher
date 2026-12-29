# The TV app and the manage page, bundled for Chrome 68.
FROM node:26.15.1-alpine AS web
WORKDIR /src
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# One static binary, standard library only.
FROM golang:1.27.5-alpine AS server
WORKDIR /src
COPY server/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /tv-launcher .

# CA roots for the https playlist and guide; an empty /data owned by the app user,
# since scratch has no shell to create it.
FROM alpine:3.25 AS base
RUN apk add --no-cache ca-certificates && mkdir -p /out/data

FROM scratch
COPY --from=base /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=base --chown=1000:1000 /out/data /data
COPY --from=server /tv-launcher /app/tv-launcher
COPY --from=web /src/dist /app/web

ENV LISTEN_ADDR=:8080 \
    DATA_DIR=/data \
    WEB_DIR=/app/web

USER 1000:1000
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/app/tv-launcher", "healthcheck"]
ENTRYPOINT ["/app/tv-launcher"]
