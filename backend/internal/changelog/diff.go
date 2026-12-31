package changelog

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

// keySep joins the parts below a field's top name, for example "outlet · size".
const keySep = " · "

type fieldKey struct{ field, key string }

// values is a snapshot broken into comparable texts: one sorted list per field and key. Empty
// values (null, "", [] and {}) are absent, so they compare as equal.
type values map[fieldKey][]string

// flatten breaks a snapshot (a JSON object) into values.
func flatten(raw []byte) (values, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var obj map[string]any
	if err := dec.Decode(&obj); err != nil {
		return nil, fmt.Errorf("decode snapshot: %w", err)
	}
	out := values{}
	for field, v := range obj {
		out.add(field, nil, v)
	}
	return out, nil
}

// add walks v: objects by name, lists of objects by position (from 1), plain lists as one value.
func (out values) add(field string, path []string, v any) {
	at := fieldKey{field, strings.Join(path, keySep)}
	switch x := v.(type) {
	case map[string]any:
		for name, el := range x {
			out.add(field, append(slices.Clip(path), name), el)
		}
	case []any:
		list := []string{}
		for _, el := range x {
			switch el.(type) {
			case map[string]any, []any:
				for i, el := range x {
					out.add(field, append(slices.Clip(path), strconv.Itoa(i+1)), el)
				}
				return
			}
			if s := scalar(el); s != "" {
				list = append(list, s)
			}
		}
		if len(list) > 0 {
			slices.Sort(list)
			out[at] = list
		}
	default:
		if s := scalar(x); s != "" {
			out[at] = []string{s}
		}
	}
}

// scalar is the text of a plain value; a number loses its trailing decimal zeros.
func scalar(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case json.Number:
		s := x.String()
		if strings.Contains(s, ".") && !strings.ContainsAny(s, "eE") {
			s = strings.TrimSuffix(strings.TrimRight(s, "0"), ".")
		}
		return s
	default:
		return fmt.Sprint(x)
	}
}

// diff lists what differs between two snapshots, sorted by field and key. It returns at most
// maxChanges of them, long texts cut, and the real number. Texts are compared before they are cut.
func diff(before, after values) ([]Change, int) {
	keys := []fieldKey{}
	for k, old := range before {
		if !slices.Equal(old, after[k]) {
			keys = append(keys, k)
		}
	}
	for k := range after {
		if _, ok := before[k]; !ok {
			keys = append(keys, k)
		}
	}
	slices.SortFunc(keys, func(a, b fieldKey) int {
		return cmp.Or(cmp.Compare(a.field, b.field), cmp.Compare(a.key, b.key))
	})
	total := len(keys)
	out := []Change{}
	for _, k := range keys[:min(total, maxChanges)] {
		c := Change{Field: k.field, Old: cutAll(before[k]), New: cutAll(after[k])}
		if k.key != "" {
			key := cut(k.key)
			c.Key = &key
		}
		out = append(out, c)
	}
	return out, total
}

// cut shortens s to maxValueRunes whole characters.
func cut(s string) string {
	n := 0
	for i := range s {
		if n == maxValueRunes {
			return s[:i]
		}
		n++
	}
	return s
}

func cutAll(in []string) []string {
	if in == nil {
		return nil
	}
	out := make([]string, len(in))
	for i, s := range in {
		out[i] = cut(s)
	}
	return out
}

// splitID splits a text that starts with an id: alone, or followed by "::" or "|" and more.
func splitID(s string) (id, rest string, ok bool) {
	const n = 36
	if len(s) < n {
		return "", "", false
	}
	if _, err := uuid.Parse(s[:n]); err != nil {
		return "", "", false
	}
	switch tail := s[n:]; {
	case tail == "":
		return s, "", true
	case strings.HasPrefix(tail, "::"):
		return s[:n], tail[2:], true
	case strings.HasPrefix(tail, "|"):
		return s[:n], tail[1:], true
	}
	return "", "", false
}

// idsIn returns the distinct ids the values and key parts start with.
func idsIn(changes []Change) []string {
	seen := map[string]bool{}
	out := []string{}
	add := func(s string) {
		if id, _, ok := splitID(s); ok && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for _, c := range changes {
		if c.Key != nil {
			for _, part := range strings.Split(*c.Key, keySep) {
				add(part)
			}
		}
		for _, s := range c.Old {
			add(s)
		}
		for _, s := range c.New {
			add(s)
		}
	}
	return out
}

// rename replaces the ids that have a name; an id without one stays as it is. Lists are sorted
// again, by name. It changes the changes in place.
func rename(changes []Change, names map[string]string) {
	one := func(s string) string {
		id, rest, ok := splitID(s)
		name, known := names[id]
		if !ok || !known {
			return s
		}
		if rest == "" {
			return name
		}
		return name + " " + rest
	}
	for _, c := range changes {
		if c.Key != nil {
			parts := strings.Split(*c.Key, keySep)
			for i := range parts {
				parts[i] = one(parts[i])
			}
			*c.Key = strings.Join(parts, keySep)
		}
		for _, list := range [][]string{c.Old, c.New} {
			for i := range list {
				list[i] = one(list[i])
			}
			slices.Sort(list)
		}
	}
}
