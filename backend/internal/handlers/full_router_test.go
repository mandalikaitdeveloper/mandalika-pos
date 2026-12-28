package handlers_test

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/db"
	"github.com/mandalika/pos-backend/internal/handlers"
	"github.com/mandalika/pos-backend/internal/server"
)

// server imports handlers, so tests inside package handlers get the real router from here.
func init() {
	handlers.FullRouter = func(cfg *config.Config, pool *pgxpool.Pool) http.Handler {
		return server.New(cfg, &db.DB{Pool: pool}, nil, nil)
	}
}
