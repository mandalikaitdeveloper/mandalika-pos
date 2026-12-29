package rules

import (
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
		"spend":  func() { SpendPasswordCheck("some password") },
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

func TestPasswordSlotsBoundTheMemory(t *testing.T) {
	// argonMemory is in KiB.
	if got := cap(hashSlots) * argonMemory; got > 256*1024 {
		t.Errorf("password checks may hold %d KiB at once, want at most 256 MiB", got)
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
