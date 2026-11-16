package main

import (
	"testing"
	"time"
)

type bankNotificationRetentionStub struct {
	limit int
	count int64
}

func (s *bankNotificationRetentionStub) PurgeExpiredBankNotificationSources(_ time.Time, limit int) (int64, error) {
	s.limit = limit
	return s.count, nil
}

func TestRunBankNotificationRetentionPass(t *testing.T) {
	stub := &bankNotificationRetentionStub{count: 3}
	got, err := runBankNotificationRetentionPass(stub, time.Now())
	if err != nil || got != 3 || stub.limit != 100 {
		t.Fatalf("retention pass = (%d, %v), limit=%d", got, err, stub.limit)
	}
	if got, err := runBankNotificationRetentionPass(nil, time.Now()); err != nil || got != 0 {
		t.Fatalf("nil retention runner = (%d, %v)", got, err)
	}
}
