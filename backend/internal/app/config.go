package app

import (
	"log"
	"os"
	"strings"

	"github.com/spf13/viper"
	"go.uber.org/zap"
)

const (
	configPath = "config"
	configName = "config"
	envPrefix  = "BICYCLETTE"
)

// initializeConfig initialize viper configuration
func initializeConfig() {
	// Load base config (default configuration)
	viper.SetConfigName(configName)
	viper.AddConfigPath(configPath)
	viper.SetConfigType("yaml")

	if err := viper.ReadInConfig(); err != nil {
		log.Fatalf("Cannot read viper configuration: %s", err)
	}

	// Load production-specific config only if APP_ENV=prod
	env := os.Getenv("APP_ENV")
	if env == "prod" {
		envConfigName := configName + ".prod"
		viper.SetConfigName(envConfigName)

		// Merge production config (non-fatal if not found)
		if err := viper.MergeInConfig(); err != nil {
			if _, ok := err.(viper.ConfigFileNotFoundError); ok {
				log.Printf("Production config file %s.yaml not found, using base config only", envConfigName)
			} else {
				log.Printf("Error reading production config %s.yaml: %s", envConfigName, err)
			}
		} else {
			log.Printf("Loaded production config: %s.yaml", envConfigName)
		}
	} else {
		log.Printf("Using default config.yaml (APP_ENV=%s)", env)
	}

	// Environment variables override nested keys: logger.production → BICYCLETTE_LOGGER_PRODUCTION
	viper.SetEnvPrefix(envPrefix)
	viper.SetEnvKeyReplacer(strings.NewReplacer(".", "_"))
	viper.AutomaticEnv()
	bindEnvs(viper.AllSettings())
}

// bindEnvs recursively binds each configuration key to its corresponding environment variable
func bindEnvs(settings map[string]interface{}, parentKey ...string) {
	for key, val := range settings {
		combinedKey := key
		if len(parentKey) > 0 {
			combinedKey = strings.Join(append(parentKey, key), ".")
		}

		if err := viper.BindEnv(combinedKey); err != nil {
			zap.L().Error("Failed to bind env var", zap.String("key", combinedKey), zap.Error(err))
		}

		if nested, ok := val.(map[string]interface{}); ok {
			bindEnvs(nested, append(parentKey, key)...)
		}
	}
}
