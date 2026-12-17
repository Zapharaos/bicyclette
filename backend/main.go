package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"github.com/Zapharaos/bicyclette/backend/internal/app"
	"github.com/Zapharaos/bicyclette/backend/internal/router"
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

var (
	// Version is the binary version + build number
	Version = ""
	// BuildDate is the date of build
	BuildDate = ""
)

func main() {
	app.Init(Version, BuildDate)
	defer app.RecoverPanic()

	r := router.New()

	srv := &http.Server{
		Addr:    fmt.Sprintf("%s:%d", viper.GetString("server.host"), viper.GetInt("server.port")),
		Handler: r.Router,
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
