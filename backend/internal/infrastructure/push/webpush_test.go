package push

import (
	"context"
	"crypto/elliptic"
	"encoding/base64"
	"errors"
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

// webPushTestSubscription builds a payload destination with a real P-256
// public key so the library path reaches the pinned dialer without network.
func webPushTestSubscription(endpoint string) WebPushSubscription {
	curve := elliptic.P256()
	scalar := make([]byte, 32)
	scalar[31] = 1
	x, y := curve.ScalarBaseMult(scalar)
	point := append([]byte{0x04}, x.Bytes()...)
	point = append(point, y.Bytes()...)
	return WebPushSubscription{
		Endpoint:  endpoint,
		P256DHKey: base64.RawURLEncoding.EncodeToString(point),
		AuthKey:   base64.RawURLEncoding.EncodeToString(make([]byte, 16)),
	}
}

func TestWebPushSendOptionsValidateTTLAndTopic(t *testing.T) {
	for _, valid := range []WebPushSendOptions{
		{TTL: 1, Topic: "a"},
		{TTL: 900, Topic: "0123456789abcdef0123456789abcdef"},
		{TTL: 60, Topic: "Abc-XYZ_01.~"},
	} {
		if err := ValidateWebPushSendOptions(valid); err != nil {
			t.Fatalf("valid options rejected: %+v err=%v", valid, err)
		}
	}
	for _, invalid := range []struct {
		name string
		opts WebPushSendOptions
		want error
	}{
		{"ttl zero", WebPushSendOptions{TTL: 0, Topic: "a"}, ErrWebPushInvalidTTL},
		{"ttl negative", WebPushSendOptions{TTL: -1, Topic: "a"}, ErrWebPushInvalidTTL},
		{"ttl above 900", WebPushSendOptions{TTL: 901, Topic: "a"}, ErrWebPushInvalidTTL},
		{"ttl far above 900", WebPushSendOptions{TTL: 3600, Topic: "a"}, ErrWebPushInvalidTTL},
		{"topic empty", WebPushSendOptions{TTL: 60}, ErrWebPushInvalidTopic},
		{"topic too long", WebPushSendOptions{TTL: 60, Topic: "0123456789abcdef0123456789abcdef0"}, ErrWebPushInvalidTopic},
		{"topic space", WebPushSendOptions{TTL: 60, Topic: "a b"}, ErrWebPushInvalidTopic},
		{"topic slash", WebPushSendOptions{TTL: 60, Topic: "a/b"}, ErrWebPushInvalidTopic},
		{"topic plus", WebPushSendOptions{TTL: 60, Topic: "a+b"}, ErrWebPushInvalidTopic},
		{"topic equals pad", WebPushSendOptions{TTL: 60, Topic: "a=="}, ErrWebPushInvalidTopic},
		{"topic percent", WebPushSendOptions{TTL: 60, Topic: "%41"}, ErrWebPushInvalidTopic},
		{"topic non-ascii", WebPushSendOptions{TTL: 60, Topic: "nhắc"}, ErrWebPushInvalidTopic},
	} {
		if err := ValidateWebPushSendOptions(invalid.opts); !errors.Is(err, invalid.want) {
			t.Fatalf("%s: err=%v want=%v", invalid.name, err, invalid.want)
		}
	}
}

func TestWebPushTransportSendWithOptionsRejectsOptionsBeforeSending(t *testing.T) {
	privateKey, publicKey, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	transport, err := NewWebPushTransport(WebPushConfig{
		Enabled:         true,
		VAPIDPublicKey:  publicKey,
		VAPIDPrivateKey: privateKey,
		Subject:         "mailto:owner@example.com",
	})
	if err != nil {
		t.Fatal(err)
	}
	options, ok := transport.(WebPushOptionsTransport)
	if !ok {
		t.Fatal("concrete transport must implement the narrow SendWithOptions extension")
	}
	subscription := webPushTestSubscription("https://127.0.0.1:9/x")
	payload := []byte(`{"kind":"transaction_reminder","tag":"0123456789abcdef0123456789abcdef"}`)
	for _, invalid := range []struct {
		name string
		opts WebPushSendOptions
		want error
	}{
		{"ttl", WebPushSendOptions{TTL: 0, Topic: "a"}, ErrWebPushInvalidTTL},
		{"topic", WebPushSendOptions{TTL: 30, Topic: "bad topic"}, ErrWebPushInvalidTopic},
	} {
		response, sendErr := options.SendWithOptions(context.Background(), subscription, payload, invalid.opts)
		if !errors.Is(sendErr, invalid.want) || response.StatusCode != 0 {
			t.Fatalf("%s: response=%+v err=%v want=%v", invalid.name, response, sendErr, invalid.want)
		}
	}
	// Valid options are forwarded into the same pinned public-only transport:
	// the private literal endpoint is refused before any connection, proving
	// the options path did not bypass the SSRF dialer.
	response, sendErr := options.SendWithOptions(context.Background(), subscription, payload, WebPushSendOptions{TTL: 300, Topic: "0123456789abcdef0123456789abcdef"})
	if !errors.Is(sendErr, ErrWebPushUnsafeDestination) {
		t.Fatalf("valid options response=%+v err=%v want=%v", response, sendErr, ErrWebPushUnsafeDestination)
	}
}
