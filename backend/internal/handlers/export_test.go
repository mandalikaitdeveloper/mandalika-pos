package handlers

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mandalika/pos-backend/internal/config"
)

// GatePool exposes the PostgreSQL gate fixture to the external handlers_test
// package (AU gate), which must import internal/server (an internal test would
// create an import cycle).
var GatePool = gatePool

// FullRouter is the production router for internal tests, set by full_router_test.go (package
// handlers_test, for the same import cycle).
var FullRouter func(*config.Config, *pgxpool.Pool) http.Handler

// ExpireErrorLogSweep makes the hourly POST-triggered error_logs sweep due again.
func ExpireErrorLogSweep(h *Handlers) { h.lastErrorLogSweep.Store(0) }
