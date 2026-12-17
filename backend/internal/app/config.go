package app

import (
	"errors"
	"log"
	"os"
	"sort"
	"strings"

	"github.com/spf13/viper"
	"go.uber.org/zap"
)

const (
	configPath = "config"
	configName = "config"
	envPrefix  = "BICYCLETTE"
)

// devDefaults maps each signing/encryption secret to its insecure placeholder value.
var devDefaults = map[string]string{ //nolint:gosec // known placeholders, refused in production
	"auth.jwt_signing_key":      "dev-auth-key-CHANGE-THIS-IN-PRODUCTION",
	"auth.token_encryption_key": "dev-token-key-CHANGE-THIS-IN-PRODUCTION",
}

// minLengthKeys must be long enough in production.
var minLengthKeys = map[string]int{"auth.jwt_signing_key": 32, "auth.token_encryption_key": 32, "postgres.password": 12}

// noSignInKey is reported when neither Strava nor OIDC is configured: nobody could sign in.
const noSignInKey = "auth.strava or auth.oidc"

// isProductionEnv reports whether the app runs in production. APP_ENV=prod is the
// canonical signal (it selects config.prod.yaml), so a missing prod file cannot
// silently downgrade to dev secrets.
func isProductionEnv() bool {
	return os.Getenv("APP_ENV") == "prod" || viper.GetString("app.env") == "production"
}

// insecureProductionSettings returns the config keys whose value is unsafe in production.
func insecureProductionSettings() []string {
	var keys []string
	for key, placeholder := range devDefaults {
		if v := viper.GetString(key); v == "" || v == placeholder {
			keys = append(keys, key)
		}
	}
	strava := viper.GetString("auth.strava.client_id") != "" && viper.GetString("auth.strava.client_secret") != ""
	oidc := viper.GetBool("auth.oidc.enabled") && viper.GetString("auth.oidc.issuer_url") != "" && viper.GetString("auth.oidc.client_id") != ""
	if !strava && !oidc {
		keys = append(keys, noSignInKey)
	}
	for key, min := range minLengthKeys {
		if len(viper.GetString(key)) < min && !contains(keys, key) {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	return keys
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// validateSecrets fatals in production on any weak or missing secret, and only warns in development.
func validateSecrets() {
	keys := insecureProductionSettings()
	if len(keys) == 0 {
		return
	}
	if isProductionEnv() {
		zap.L().Fatal("Insecure or missing setting in production mode: set a strong value via the matching BICYCLETTE_ environment variable",
			zap.Strings("config_keys", keys))
	}
	zap.L().Warn("Development settings in use: INSECURE for production", zap.Strings("config_keys", keys))
}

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
			if errors.As(err, new(viper.ConfigFileNotFoundError)) {
				log.Printf("Production config file %s.yaml not found, using base config only", envConfigName)
			} else {
				log.Printf("Error reading production config %s.yaml: %s", envConfigName, err)
			}
		} else {
			log.Printf("Loaded production config: %s.yaml", envConfigName)
		}
	} else {
		log.Printf("Using default config.yaml (APP_ENV=%q)", env) //nolint:gosec // the operator sets APP_ENV, not a client
	}

	// Environment variables override nested keys: logger.production → BICYCLETTE_LOGGER_PRODUCTION
	viper.SetEnvPrefix(envPrefix)
	viper.SetEnvKeyReplacer(strings.NewReplacer(".", "_"))
	viper.AutomaticEnv()
	bindEnvs(viper.AllSettings())

	validateSecrets()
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
