FROM golang:1.26-alpine AS build
# Build stage

WORKDIR /app

RUN apk --no-cache add make

# Copy go.mod and go.sum files first (for better layer caching)
COPY go.mod go.sum ./
RUN go mod download && go mod verify

COPY . .

ARG TAG=v1.0.0
ARG BUILD=0
RUN make build TAG=${TAG} BUILD=${BUILD}

FROM alpine:3.22

WORKDIR /app

# tzdata: IANA timezones, ca-certificates: outbound HTTPS (Strava later)
RUN apk --no-cache add tzdata ca-certificates

# Non-root runtime user; logs is its only writable directory
RUN adduser -D -u 10001 app && mkdir -p /app/logs && chown -R app:app /app/logs

COPY --from=build /app/bin/bicyclette-backend .
COPY --from=build /app/config ./config

VOLUME /app/logs

EXPOSE 3000

USER app

CMD ["./bicyclette-backend"]
