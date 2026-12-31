package changelog

import (
	"context"
	"strings"
	"testing"
	"unicode/utf8"
)

func mustDiff(t *testing.T, before, after string) ([]Change, int) {
	t.Helper()
	parse := func(raw string) values {
		if raw == "" {
			return nil
		}
		v, err := flatten([]byte(raw))
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	return diff(parse(before), parse(after))
}

func text(c Change) string {
	key := ""
	if c.Key != nil {
		key = *c.Key
	}
	return c.Field + "[" + key + "] " + strings.Join(c.Old, ",") + " > " + strings.Join(c.New, ",")
}

func TestDiffStoresOnlyDifferences(t *testing.T) {
	got, n := mustDiff(t,
		`{"name":"A","price":{"o1":{"50ml":120000.00,"100ml":200000}},"description":null,"tags":[],"note":"","list":["b","a"],"on":true}`,
		`{"name":"A","price":{"o1":{"50ml":130000,"100ml":200000.00}},"description":"","tags":null,"note":null,"list":["a","b"],"on":false}`)
	var lines []string
	for _, c := range got {
		lines = append(lines, text(c))
	}
	want := []string{"on[] true > false", "price[o1 · 50ml] 120000 > 130000"}
	if strings.Join(lines, "|") != strings.Join(want, "|") || n != 2 {
		t.Fatalf("got %d %q, want %q", n, lines, want)
	}
}

func TestDiffWalksListsOfObjects(t *testing.T) {
	got, _ := mustDiff(t, `{"rules":{"tiers":[{"min":1},{"min":5}]}}`, `{"rules":{"tiers":[{"min":1},{"min":6}]}}`)
	if len(got) != 1 || text(got[0]) != "rules[tiers · 2 · min] 5 > 6" {
		t.Fatalf("got %+v", got)
	}
}

func TestDiffCapsAndCounts(t *testing.T) {
	var after []string
	for i := range 400 {
		after = append(after, `"k`+string(rune('a'+i%26))+string(rune('a'+i/26))+`":1`)
	}
	got, n := mustDiff(t, `{}`, `{"m":{`+strings.Join(after, ",")+`}}`)
	if len(got) != maxChanges || n != 400 {
		t.Fatalf("stored %d of %d", len(got), n)
	}
	got, _ = mustDiff(t, `{}`, `{"note":"`+strings.Repeat("é", maxValueRunes+5)+`"}`)
	if s := got[0].New[0]; utf8.RuneCountInString(s) != maxValueRunes || !utf8.ValidString(s) {
		t.Fatalf("text cut to %d runes", utf8.RuneCountInString(s))
	}
	// Two texts that differ only after the cut are still a change.
	long := strings.Repeat("a", maxValueRunes)
	if got, _ = mustDiff(t, `{"note":"`+long+`x"}`, `{"note":"`+long+`y"}`); len(got) != 1 {
		t.Fatalf("a change behind the cut was lost: %+v", got)
	}
}

func TestIDsBecomeNames(t *testing.T) {
	const a, b = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
	key := a + " · 50ml"
	changes := []Change{{Field: "unavailable", Key: &key, Old: []string{a + "|50ml", b}, New: []string{a + "::Parfum", a}}}
	if ids := idsIn(changes); len(ids) != 2 {
		t.Fatalf("ids = %v", ids)
	}
	rename(changes, map[string]string{a: "Zeta"})
	want := "unavailable[Zeta · 50ml] " + b + ",Zeta 50ml > Zeta,Zeta Parfum"
	if got := text(changes[0]); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestNoSecretInAnySnapshot(t *testing.T) {
	kinds := Kinds()
	if len(kinds) == 0 {
		t.Fatal("no kinds")
	}
	for _, k := range kinds {
		q := strings.ToLower(k.snapshot)
		for _, bad := range []string{"password", "pin_hash", "*"} {
			if strings.Contains(q, bad) {
				t.Errorf("%s snapshot contains %q", k.Type, bad)
			}
		}
	}
}

func TestActorAndSource(t *testing.T) {
	with := WithActor(context.Background(), "u1")
	for _, c := range []struct {
		ctx               context.Context
		explicit          string
		source, wantActor string
	}{
		{with, "", "user", "u1"},
		{context.Background(), "", "system", ""},
		{with, "import", "import", "u1"},
		{context.Background(), "erp", "erp", ""},
	} {
		source, actor := sourceOf(c.ctx, c.explicit)
		if source != c.source || actor != c.wantActor {
			t.Errorf("sourceOf(%q) = %q %q, want %q %q", c.explicit, source, actor, c.source, c.wantActor)
		}
	}
}
