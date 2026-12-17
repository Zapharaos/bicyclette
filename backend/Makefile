# App
APP ?= bicyclette-backend
GOOS ?=
TAG ?= v0.0.0
BUILD ?= 0
BUILD_DATE = $(shell date +%FT%T)

# Go variables
GO111MODULE ?= on
GOPROXY ?= "https://proxy.golang.org,direct"
GOSUMDB ?= "sum.golang.org"
CGO_ENABLED ?= 0
GOINSECURE ?=
GONOSUMDB ?=
GO_OPT=GOPROXY=$(GOPROXY) GOINSECURE=$(GOINSECURE) GONOSUMDB=$(GONOSUMDB) GOSUMDB=$(GOSUMDB) GO111MODULE=$(GO111MODULE) CGO_ENABLED=$(CGO_ENABLED) GOOS=$(GOOS)

# Docker
DOCKER_COMPOSE = docker compose
DOCKER_FILE = docker-compose.dev.yml
DOCKER_IMAGE ?= $(APP):$(TAG)

# Help command to display usage
help:
	@echo "Usage:"
	@echo "  make build               - Build Go executable"
	@echo "  make run                 - Run Go executable"
	@echo "  make docker-build        - Build Docker services"
	@echo "  make docker-up / docker-down / docker-logs / docker-restart / docker-ps"
	@echo "  make test                - Run the tests"

.PHONY: help build run test docker-build docker-up docker-down docker-logs docker-restart docker-ps

# Build the Go executable into bin/, with the version and build date
build:
	$(GO_OPT) CGO_ENABLED=$(CGO_ENABLED) GOOS=$(GOOS) go build \
		-ldflags "-s -w -X main.Version=$(TAG)+$(BUILD) -X main.BuildDate=$(BUILD_DATE)" \
		-o bin/$(APP) .

run: build
	./bin/$(APP)

test:
	go test ./... -race

docker-build:
	$(DOCKER_COMPOSE) -f $(DOCKER_FILE) build

docker-up:
	$(DOCKER_COMPOSE) -f $(DOCKER_FILE) up -d

docker-down:
	$(DOCKER_COMPOSE) -f $(DOCKER_FILE) down

docker-logs:
	$(DOCKER_COMPOSE) -f $(DOCKER_FILE) logs -f

docker-restart: docker-down docker-up

docker-ps:
	$(DOCKER_COMPOSE) -f $(DOCKER_FILE) ps
