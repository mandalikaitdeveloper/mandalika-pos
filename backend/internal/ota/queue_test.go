package ota

import (
	"net/url"
	"testing"
	"time"
)

func TestQueueFromQuery(t *testing.T) {
	cases := []struct {
		name, q string
		want    *ReportedQueue
		state   string
	}{
		{"absent", "", nil, ""},
		{"age without count", "queueAgeSec=5", nil, ""},
		{"empty", "queueCount=0", &ReportedQueue{}, "empty"},
		{"empty ignores the age", "queueCount=0&queueAgeSec=90", &ReportedQueue{}, "empty"},
		{"some", "queueCount=3&queueAgeSec=3599", &ReportedQueue{Count: 3, OldestAge: 3599 * time.Second}, "some"},
		{"old", "queueCount=3&queueAgeSec=3600", &ReportedQueue{Count: 3, OldestAge: time.Hour}, "old"},
		{"limits", "queueCount=100000&queueAgeSec=31622400", &ReportedQueue{Count: 100000, OldestAge: 31622400 * time.Second}, "old"},
		{"cannot be read", "queueCount=unknown", &ReportedQueue{Unknown: true}, "unknown"},
		{"missing age", "queueCount=3", nil, ""},
		{"bad age", "queueCount=3&queueAgeSec=soon", nil, ""},
		{"negative age", "queueCount=3&queueAgeSec=-1", nil, ""},
		{"age too large", "queueCount=3&queueAgeSec=31622401", nil, ""},
		{"negative count", "queueCount=-1", nil, ""},
		{"text", "queueCount=many", nil, ""},
		{"fraction", "queueCount=1.5", nil, ""},
		{"count too large", "queueCount=100001&queueAgeSec=1", nil, ""},
		{"blank", "queueCount=", nil, ""},
	}
	for _, c := range cases {
		q, err := url.ParseQuery(c.q)
		if err != nil {
			t.Fatal(err)
		}
		got := QueueFromQuery(q)
		if (got == nil) != (c.want == nil) || (got != nil && *got != *c.want) {
			t.Errorf("%s: queue = %+v, want %+v", c.name, got, c.want)
		}
		if got.State() != c.state {
			t.Errorf("%s: state = %q, want %q", c.name, got.State(), c.state)
		}
	}
}
