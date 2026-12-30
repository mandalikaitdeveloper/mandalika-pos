package ota

import (
	"net/url"
	"strconv"
	"time"
)

// QueueOldAfter: unsent data this old is not a normal moment between two tries.
const QueueOldAfter = time.Hour

const (
	maxQueueCount  = 100000
	maxQueueAgeSec = 31622400 // 366 days
	queueUnknown   = "unknown"
)

// ReportedQueue is what a tablet says about data it has not sent yet.
type ReportedQueue struct {
	Unknown   bool // the tablet cannot read its queue; the other fields are zero
	Count     int
	OldestAge time.Duration // 0 when Count is 0
}

// QueueFromQuery reads queueCount and queueAgeSec. nil = not sent or not valid; the poll is never refused.
func QueueFromQuery(q url.Values) *ReportedQueue {
	raw := q.Get("queueCount")
	if raw == queueUnknown {
		return &ReportedQueue{Unknown: true}
	}
	count, err := strconv.Atoi(raw)
	if err != nil || count < 0 || count > maxQueueCount {
		return nil
	}
	if count == 0 {
		return &ReportedQueue{}
	}
	age, err := strconv.Atoi(q.Get("queueAgeSec"))
	if err != nil || age < 0 || age > maxQueueAgeSec {
		return nil
	}
	return &ReportedQueue{Count: count, OldestAge: time.Duration(age) * time.Second}
}

// State is "unknown", "empty", "some" or "old"; "" for nil.
func (q *ReportedQueue) State() string {
	switch {
	case q == nil:
		return ""
	case q.Unknown:
		return queueUnknown
	case q.Count == 0:
		return "empty"
	case q.OldestAge >= QueueOldAfter:
		return "old"
	}
	return "some"
}
