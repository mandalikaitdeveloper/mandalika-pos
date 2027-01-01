package rules

import (
	"errors"
	"os"
	"regexp"
	"strconv"
	"testing"
	"time"
)

// fillHashSlots takes every free slot and returns them when the test ends.
func fillHashSlots(t *testing.T) {
	t.Helper()
	for range maxParallelHashes {
		hashSlots <- struct{}{}
	}
	t.Cleanup(func() {
		for len(hashSlots) > 0 {
			<-hashSlots
		}
	})
}

func TestPasswordChecksWaitForAFreeSlot(t *testing.T) {
	// Made before the slots are taken: hashing needs one.
	hash, err := HashPassword("some password")
	if err != nil {
		t.Fatal(err)
	}
	for name, work := range map[string]func(){
		"spend":  func() { _ = SpendPasswordCheck("some password") },
		"hash":   func() { _, _ = HashPassword("some password") },
		"verify": func() { _, _ = VerifyPassword("some password", hash) },
	} {
		t.Run(name, func(t *testing.T) {
			fillHashSlots(t)
			done := make(chan struct{})
			go func() {
				work()
				close(done)
			}()
			select {
			case <-done:
				t.Fatal("password work ran while every slot was taken")
			case <-time.After(500 * time.Millisecond):
			}
			<-hashSlots
			select {
			case <-done:
			case <-time.After(30 * time.Second):
				t.Fatal("the password work did not run after a slot was freed")
			}
		})
	}
}

// The server's container has 512 MiB. Every running check holds argonMemory, and as much again may
// wait for the garbage collector, which keeps to a limit only when it knows one: GOMEMLIMIT, set in
// the Dockerfile.
func TestPasswordChecksFitTheServersMemory(t *testing.T) {
	const containerMiB, serverItselfMiB = 512, 100
	dockerfile, err := os.ReadFile("../../Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?m)^ENV GOMEMLIMIT=(\d+)MiB\r?$`).FindSubmatch(dockerfile)
	if m == nil {
		t.Fatal("the Dockerfile sets no GOMEMLIMIT: the program does not know how much memory it has")
	}
	limitMiB, err := strconv.Atoi(string(m[1]))
	if err != nil {
		t.Fatal(err)
	}
	// A quarter stays free for what the limit does not count (stacks, the binary, network buffers).
	if limitMiB > containerMiB*3/4 {
		t.Errorf("GOMEMLIMIT = %d MiB, want at most three quarters of the container's %d MiB", limitMiB, containerMiB)
	}
	// argonMemory is in KiB.
	if checksMiB := 2 * cap(hashSlots) * argonMemory / 1024; checksMiB+serverItselfMiB > limitMiB {
		t.Errorf("password checks can take %d MiB (running and not yet cleaned up) and the server %d MiB, more than GOMEMLIMIT = %d MiB",
			checksMiB, serverItselfMiB, limitMiB)
	}
}

func TestPasswordSlotIsFreedAfterAPanic(t *testing.T) {
	// argon2 panics on zero rounds.
	const zeroRounds = "$argon2id$v=19$m=65536,t=0,p=4$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA"
	good, err := HashPassword("some password")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range maxParallelHashes + 1 {
			func() {
				defer func() {
					if recover() == nil {
						t.Error("expected a panic")
					}
				}()
				_, _ = VerifyPassword("some password", zeroRounds)
			}()
		}
		if ok, err := VerifyPassword("some password", good); err != nil || !ok {
			t.Errorf("verify after panics: ok=%v err=%v", ok, err)
		}
	}()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		for len(hashSlots) > 0 { // let the stuck check finish
			<-hashSlots
		}
		t.Fatal("a slot was not freed after a panic")
	}
}

func TestPasswordWorkGivesUpWhenNoSlotFrees(t *testing.T) {
	// Made before the slots are taken: hashing needs one.
	hash, err := HashPassword("some password")
	if err != nil {
		t.Fatal(err)
	}
	const wait = 100 * time.Millisecond
	release := HoldPasswordSlots(wait)
	defer release()
	for name, work := range map[string]func() error{
		"spend": func() error { return SpendPasswordCheck("some password") },
		"hash": func() error {
			_, err := HashPassword("some password")
			return err
		},
		"verify": func() error {
			ok, err := VerifyPassword("some password", hash)
			if ok {
				t.Error("a password was accepted without being checked")
			}
			return err
		},
	} {
		start := time.Now()
		if err := work(); !errors.Is(err, ErrPasswordBusy) {
			t.Errorf("%s: err = %v, want ErrPasswordBusy", name, err)
		}
		if waited := time.Since(start); waited < wait {
			t.Errorf("%s gave up after %v, want at least %v", name, waited, wait)
		}
	}
	release()
	if n := len(hashSlots); n != 0 {
		t.Errorf("slots still taken after release = %d, want 0", n)
	}
	if hashSlotWait != passwordSlotWait {
		t.Errorf("wait after release = %v, want %v", hashSlotWait, passwordSlotWait)
	}
	if ok, err := VerifyPassword("some password", hash); err != nil || !ok {
		t.Errorf("verify after release: ok=%v err=%v", ok, err)
	}
}

// A request can wait twice (the old password, then the new one), and both waits must end well
// before the server gives up on the request (25 s) and on writing the answer (30 s).
func TestPasswordSlotWaitFitsARequest(t *testing.T) {
	if hashSlotWait != passwordSlotWait {
		t.Errorf("wait = %v, want %v", hashSlotWait, passwordSlotWait)
	}
	if passwordSlotWait <= 0 || passwordSlotWait > 5*time.Second {
		t.Errorf("wait for a password slot = %v, want at most 5s", passwordSlotWait)
	}
}
