package database

import (
	"fmt"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq" // registers the "postgres" driver
	"github.com/spf13/viper"
)

// OpenPostgres connects to Postgres with the postgres.* settings and checks the connection.
func OpenPostgres() (*sqlx.DB, error) {
	dsn := fmt.Sprintf("host=%s port=%d user=%s password=%s dbname=%s sslmode=%s",
		viper.GetString("postgres.hostname"),
		viper.GetInt("postgres.port"),
		viper.GetString("postgres.username"),
		viper.GetString("postgres.password"),
		viper.GetString("postgres.dbname"),
		viper.GetString("postgres.sslmode"),
	)

	db, err := sqlx.Open("postgres", dsn)
	if err != nil {
		return nil, err
	}
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, err
	}

	db.SetMaxOpenConns(viper.GetInt("postgres.conn_pool_max_open"))
	db.SetMaxIdleConns(viper.GetInt("postgres.conn_pool_max_idle"))
	return db, nil
}
