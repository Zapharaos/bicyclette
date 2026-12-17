package app

import (
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

// RecoverPanic is a function that recovers from a panic and logs the error.
func RecoverPanic() {
	if r := recover(); r != nil {
		zap.L().Error("Unhandled panic occurred", zap.Any("panic", r))
		panic(r)
	}
}

// Init initializes the application.
func Init(version, buildDate string) {
	initBootstrapLogger()
	initializeConfig()
	initLogger(viper.GetBool("logger.production"))

	zap.L().Info("Starting Bicyclette API", zap.String("version", version), zap.String("build_date", buildDate))
}
