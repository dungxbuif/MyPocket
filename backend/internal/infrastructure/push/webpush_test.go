package push

import (
	"context"
	"net"
	"testing"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
)

func TestWebPushConfigValidatesVAPIDPairAndSubscriber(t *testing.T) {
	privateKey, publicKey, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	valid := WebPushConfig{
		Enabled:         true,
		VAPIDPublicKey:  publicKey,
		VAPIDPrivateKey: privateKey,
		Subject:         "mailto:owner@example.com",
	}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid config: %v", err)
	}
	if _, err := NewWebPushTransport(valid); err != nil {
		t.Fatalf("valid transport: %v", err)
	}
	for _, broken := range []WebPushConfig{
		{Enabled: true, VAPIDPublicKey: publicKey, VAPIDPrivateKey: "", Subject: "mailto:owner@example.com"},
		{Enabled: true, VAPIDPublicKey: "not-base64", VAPIDPrivateKey: privateKey, Subject: "mailto:owner@example.com"},
		{Enabled: true, VAPIDPublicKey: privateKey, VAPIDPrivateKey: privateKey, Subject: "mailto:owner@example.com"},
		{Enabled: true, VAPIDPublicKey: publicKey, VAPIDPrivateKey: privateKey, Subject: "owner@example.com"},
		{Enabled: true, VAPIDPublicKey: publicKey, VAPIDPrivateKey: privateKey, Subject: "https://"},
		{Enabled: true, VAPIDPublicKey: publicKey, VAPIDPrivateKey: privateKey, Subject: "mailto:", TTL: -1},
	} {
		if err := broken.Validate(); err == nil {
			t.Fatalf("invalid config accepted: %+v", broken)
		}
		if _, err := NewWebPushTransport(broken); err == nil {
			t.Fatalf("invalid transport accepted: %+v", broken)
		}
	}
}

func TestPublicWebPushDestinationRejectsUnsafeRanges(t *testing.T) {
	for _, raw := range []string{
		"127.0.0.1",
		"10.0.0.1",
		"172.16.0.1",
		"192.168.1.1",
		"169.254.169.254",
		"100.64.0.1",
		"198.18.0.1",
		"0.0.0.0",
		"::1",
		"fe80::1",
		"fc00::1",
	} {
		if IsPublicWebPushDestination(net.ParseIP(raw)) {
			t.Fatalf("unsafe address accepted: %s", raw)
		}
	}
	for _, raw := range []string{"142.250.72.14", "8.8.8.8", "2606:4700:4700::1111"} {
		if !IsPublicWebPushDestination(net.ParseIP(raw)) {
			t.Fatalf("public address rejected: %s", raw)
		}
	}
}

func TestPinnedDialerRejectsPrivateDNSBeforeConnecting(t *testing.T) {
	dialer := newPinnedPublicDialer(&net.Dialer{Timeout: time.Second})
	dialer.lookup = func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}, nil
	}
	if _, err := dialer.DialContext(context.Background(), "tcp", "fcm.googleapis.com:443"); err != ErrWebPushUnsafeDestination {
		t.Fatalf("private DNS err=%v", err)
	}
	if _, err := dialer.DialContext(context.Background(), "tcp", "192.168.1.10:443"); err != ErrWebPushUnsafeDestination {
		t.Fatalf("literal private address err=%v", err)
	}
}
