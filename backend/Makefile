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
