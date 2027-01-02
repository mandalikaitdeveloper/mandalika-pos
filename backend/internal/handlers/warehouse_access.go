package handlers

import (
	"net/http"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/httpx"
)

// MsgWarehouseListRefused is the refusal of the warehouse list to a cashier.
const MsgWarehouseListRefused = "Daftar gudang tidak tersedia untuk akun ini."

// warehouseListPermissions are the rights whose pages name a warehouse.
var warehouseListPermissions = []string{"manage_inventory", "request_stock", "manage_stock_count", "manage_outlets"}

// RequireWarehouseListReader refuses the warehouse list (names and addresses) to a cashier
// who holds none of warehouseListPermissions.
func RequireWarehouseListReader() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			allowed := r.Context().Value(auth.CtxRole) != "cashier"
			for _, p := range warehouseListPermissions {
				allowed = allowed || auth.HasPermission(r.Context(), p)
			}
			if !allowed {
				httpx.Err(w, http.StatusForbidden, MsgWarehouseListRefused)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// MsgWarehouseManageRefused is the refusal of a change to the warehouses themselves.
const MsgWarehouseManageRefused = "Hanya admin atau Manajer Semua Outlet yang dapat mengubah data gudang."

// RequireWarehouseManager limits creating, changing and deleting a warehouse to an admin or a
// "Semua Outlet" manager: every outlet uses the same warehouses. Their stock has its own rules.
func RequireWarehouseManager() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !auth.CatalogueWide(r.Context()) {
				httpx.Err(w, http.StatusForbidden, MsgWarehouseManageRefused)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
