package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/rules"
)

// ResetPasswordByEmail sets a new password for the account with this email, in any letter case, and
// signs it out everywhere (same transaction as the admin reset endpoint). It is used by cmd/seed
// -reset-admin-password, which the staging copy script runs after restoring a copy of production
// data, because seeding skips an admin that already exists and the copy carries production's password.
// ErrNotFound when no admin has that email. Postgres is the authority for sessions; the Redis
// housekeeping of the HTTP handler (refresh markers, lockout counters) is skipped, so run it before the
// staging server starts, as the copy script does.
func (s *Store) ResetPasswordByEmail(ctx context.Context, email, password string) (ResetResult, error) {
	if err := rules.ValidatePassword(password); err != nil {
		return ResetResult{}, fmt.Errorf("password: %w", err)
	}
	var id string
	err := s.Pool.QueryRow(ctx, `SELECT u.id::text FROM users u WHERE u.role = 'admin' AND `+emailMatch+emailFirst,
		normalizeEmail(email)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return ResetResult{}, ErrNotFound
	}
	if err != nil {
		return ResetResult{}, err
	}
	hash, err := rules.HashPassword(password)
	if err != nil {
		return ResetResult{}, err
	}
	return s.ResetPassword(ctx, id, hash)
}
