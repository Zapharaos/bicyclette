package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/admin"
	"github.com/Zapharaos/bicyclette/backend/internal/app"
	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/Zapharaos/bicyclette/backend/internal/database"
	"github.com/Zapharaos/bicyclette/backend/internal/friends"
	"github.com/Zapharaos/bicyclette/backend/internal/grouprides"
	"github.com/Zapharaos/bicyclette/backend/internal/router"
	"github.com/Zapharaos/bicyclette/backend/internal/routes"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/Zapharaos/bicyclette/backend/migrations"
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

// Swagger: `make swagger-init` writes docs/swagger.yaml from these annotations and the
// handlers' ones; `make swagger-gen` turns it into the Angular client (frontend/src/app/core/api).
//
//	@title						Bicyclette API
//	@version					1.0
//	@description				Indoor cycling: riders, routes, rides.
//	@BasePath					/
//	@securityDefinitions.apikey	Bearer
//	@in							header
//	@name						Authorization
//	@description				"Bearer <JWT>", from /api/v1/auth/exchange or /api/v1/auth/password/login.

var (
	// Version is the binary version + build number
	Version = ""
	// BuildDate is the date of build
	BuildDate = ""
)

func main() {
	app.Init(Version, BuildDate)
	defer app.RecoverPanic()

	// shortcut: no reconnect loop like purch's health monitor; the process exits and Docker restarts it. Add one if Postgres restarts on its own become common.
	db, err := database.OpenPostgres()
	if err != nil {
		zap.L().Fatal("Cannot connect to Postgres", zap.Error(err))
	}
	defer db.Close()
	if viper.GetBool("postgres.migrate_on_startup") {
		if err := migrations.Migrate(db.DB); err != nil {
			zap.L().Fatal("Cannot migrate the database", zap.Error(err))
		}
	}

	store := users.NewPostgres(db)
	adminStore := admin.NewStore(db)
	a, err := auth.New(store, adminStore)
	if err != nil {
		zap.L().Fatal("Cannot set up sign-in", zap.Error(err))
	}

	rts := routes.NewStore(db)
	r := router.New(db.PingContext, a, store, adminStore, rts, friends.NewStore(db), grouprides.NewStore(db, rts))

	srv := &http.Server{
		Addr:    fmt.Sprintf("%s:%d", viper.GetString("server.host"), viper.GetInt("server.port")),
		Handler: r.Router,
		// Slow clients must not hold connections open forever (Slowloris).
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       5 * time.Minute, // a 20 MB import on a slow connection fits
		IdleTimeout:       2 * time.Minute,
	}

	done := make(chan os.Signal, 1)
	signal.Notify(done, os.Interrupt, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			zap.L().Fatal("server listen", zap.Error(err))
		}
	}()
	zap.L().Info("Server started", zap.String("addr", srv.Addr))

	<-done

	zap.L().Info("Gracefully shutting down server")
	zap.L().Info("If you want to force shutdown, press Ctrl+C again (not recommended)")
	go func() {
		<-done
		zap.L().Fatal("User forced shutdown")
	}()

	if err := srv.Shutdown(context.Background()); err != nil {
		zap.L().Fatal("Server shutdown failed", zap.Error(err))
	}

	zap.L().Info("Server shutdown")
}
