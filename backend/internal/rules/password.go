package rules

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

// argon2id parameters — OWASP-aligned baseline.
const (
	argonTime    = 1
	argonMemory  = 64 * 1024 // 64 MiB
	argonThreads = 4
	argonKeyLen  = 32
	argonSaltLen = 16
)

// maxParallelHashes bounds the memory of password checks: each one needs argonMemory (64 MiB), and as
// much again can wait for the garbage collector (see GOMEMLIMIT in the Dockerfile). The server has one
// processor, so more checks at once would not finish sooner.
const maxParallelHashes = 2

var hashSlots = make(chan struct{}, maxParallelHashes)

// passwordSlotWait is the longest a password check waits for a free slot.
const passwordSlotWait = 5 * time.Second

// hashSlotWait is passwordSlotWait, shortened only by HoldPasswordSlots.
var hashSlotWait = passwordSlotWait

// PasswordBusyRetryAfterSeconds is the Retry-After sent with ErrPasswordBusy.
const PasswordBusyRetryAfterSeconds = 5

// ErrPasswordBusy means no slot became free in time, so nothing was checked. It says nothing about
// the password: a caller must not count it as a wrong one. Safe to show to the client.
var ErrPasswordBusy = errors.New("Server sedang sibuk. Coba lagi sebentar.")

// takeHashSlot takes a free slot at once, else waits at most hashSlotWait for one.
func takeHashSlot() bool {
	select {
	case hashSlots <- struct{}{}:
		return true
	default:
	}
	timer := time.NewTimer(hashSlotWait)
	defer timer.Stop()
	select {
	case hashSlots <- struct{}{}:
		return true
	case <-timer.C:
		return false
	}
}

// HoldPasswordSlots takes every slot and shortens the wait to the given one until release is called
// (calling it again does nothing). Only for tests of what a caller does with ErrPasswordBusy.
func HoldPasswordSlots(wait time.Duration) (release func()) {
	for range maxParallelHashes {
		hashSlots <- struct{}{}
	}
	hashSlotWait = wait
	var once sync.Once
	return func() {
		once.Do(func() {
			hashSlotWait = passwordSlotWait
			for range maxParallelHashes {
				<-hashSlots
			}
		})
	}
}

// idKey is argon2.IDKey once a slot is free.
func idKey(password, salt []byte, t, m uint32, p uint8, n uint32) ([]byte, error) {
	if !takeHashSlot() {
		return nil, ErrPasswordBusy
	}
	defer func() { <-hashSlots }()
	return argon2.IDKey(password, salt, t, m, p, n), nil
}

// SpendPasswordCheck does the work of one password check and drops the result.
func SpendPasswordCheck(password string) error {
	_, err := idKey([]byte(password), make([]byte, argonSaltLen), argonTime, argonMemory, argonThreads, argonKeyLen)
	return err
}

func HashPassword(password string) (string, error) {
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	hash, err := idKey([]byte(password), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(hash),
	), nil
}

var errBadHash = errors.New("invalid password hash format")

func VerifyPassword(password, encoded string) (bool, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false, errBadHash
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil {
		return false, errBadHash
	}
	var mem uint32
	var t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &mem, &t, &p); err != nil {
		return false, errBadHash
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false, errBadHash
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		return false, errBadHash
	}
	got, err := idKey([]byte(password), salt, t, mem, p, uint32(len(want)))
	if err != nil {
		return false, err
	}
	return subtle.ConstantTimeCompare(got, want) == 1, nil
}

// Password length bounds for admin-set passwords. Min counts runes, not bytes,
// so non-ASCII passwords are not penalised; max keeps argon2 input bounded.
const (
	MinPasswordRunes = 8
	MaxPasswordRunes = 128
)

// ErrWeakPassword is returned by ValidatePassword; safe to show to the client.
var ErrWeakPassword = errors.New("password must be 8-128 characters")

// ValidatePassword enforces the password strength rule.
func ValidatePassword(password string) error {
	n := utf8.RuneCountInString(password)
	if n < MinPasswordRunes || n > MaxPasswordRunes {
		return ErrWeakPassword
	}
	return nil
}
