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

# Swagger: spec from the annotations (swag), then the Angular client (openapi-generator), both in Docker
SWAG_VERSION = v2.0.0-rc6
GO_IMAGE = golang:1.26
OPENAPI_GENERATOR_IMAGE = openapitools/openapi-generator-cli:v7.28.0
UI_API_DIR ?= ../frontend/src/app/core/api

# Docker
DOCKER_COMPOSE = docker compose
DOCKER_FILE = docker-compose.yml
DOCKER_IMAGE ?= $(APP):$(TAG)

# Help command to display usage
help:
	@echo "Usage:"
	@echo "  make build               - Build Go executable"
	@echo "  make run                 - Run Go executable"
	@echo "  make docker-build        - Build Docker services"
	@echo "  make docker-up / docker-down / docker-logs / docker-restart / docker-ps"
	@echo "  make test                - Run the tests"
	@echo "  make swagger             - swagger-init then swagger-gen"
	@echo "  make swagger-init        - Generate docs/swagger.yaml from the annotations (Docker)"
	@echo "  make swagger-gen         - Generate the Angular client into $(UI_API_DIR) (Docker)"
	@echo "  make swagger-ui          - Serve the docs on http://localhost:8081 (Docker)"

.PHONY: help build run test swagger swagger-init swagger-gen swagger-ui docker-build docker-up docker-down docker-logs docker-restart docker-ps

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

swagger: swagger-init swagger-gen

swagger-init:
	docker run --rm -e GOTOOLCHAIN=auto -v "$(CURDIR)":/code -v bicyclette-gomod:/go/pkg/mod -w /code $(GO_IMAGE) \
		sh -c "go install github.com/swaggo/swag/v2/cmd/swag@$(SWAG_VERSION) && swag init --v3.1 -g main.go -d ./ --parseInternal --parseDependency -ot yaml -o docs"

swagger-gen:
	mkdir -p "$(UI_API_DIR)"
	docker run --rm -v "$(CURDIR)/docs":/local/docs -v "$$(cd $(UI_API_DIR) && pwd)":/local/out $(OPENAPI_GENERATOR_IMAGE) \
		generate -i /local/docs/swagger.yaml -g typescript-angular -o /local/out \
		--additional-properties=providedIn=root,fileNaming=kebab-case

swagger-ui:
	docker run --rm -d -p 8081:8080 -e SWAGGER_JSON=/docs/swagger.yaml -v "$(CURDIR)/docs":/docs swaggerapi/swagger-ui
	@echo "Swagger UI: http://localhost:8081"
