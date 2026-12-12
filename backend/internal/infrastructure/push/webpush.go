package push

import (
	"context"
	"crypto/elliptic"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
)

var (
	ErrWebPushInvalidConfig     = errors.New("web push VAPID configuration is invalid")
	ErrWebPushUnsafeDestination = errors.New("web push endpoint does not resolve to a public address")
	ErrWebPushInvalidTTL        = errors.New("web push per-send TTL must be between 1 and 900 seconds")
	ErrWebPushInvalidTopic      = errors.New("web push topic must be at most 32 URL-safe characters")
)

const (
	defaultWebPushTTL     = 3600
	defaultWebPushTimeout = 20 * time.Second
	maxWebPushTTL         = 24 * 60 * 60

	// WebPushSendMinTTL and WebPushSendMaxTTL bound the RFC 8030 TTL the
	// per-send options path accepts. The daily sender keeps its fixed
	// config TTL and never uses these bounds.
	WebPushSendMinTTL = 1
	// WebPushSendMaxTTL equals the per-transaction reminder lateness
	// window: an undelivered reminder must not linger at a push service
	// after its due window closed.
	WebPushSendMaxTTL = 900
	// MaxWebPushTopicLength is the opaque Web Push Topic header bound.
	MaxWebPushTopicLength = 32
)

// WebPushConfig is the server-only VAPID sender configuration. The public key
// may be returned to a browser; the private key and subject must never be
// logged or included in a notification payload.
type WebPushConfig struct {
	Enabled         bool
	VAPIDPublicKey  string
	VAPIDPrivateKey string
	Subject         string
	TTL             int
	Timeout         time.Duration
}

// Validate proves the VAPID key pair and subscriber are usable before a
// sender or worker is activated. It does not inspect the Enabled flag.
func (c WebPushConfig) Validate() error {
	publicKey := strings.TrimSpace(c.VAPIDPublicKey)
	privateKey := strings.TrimSpace(c.VAPIDPrivateKey)
	if publicKey == "" || privateKey == "" {
		return ErrWebPushInvalidConfig
	}
	subject := strings.TrimSpace(c.Subject)
	switch {
	case strings.HasPrefix(subject, "mailto:"):
		if stringAfterPrefix(subject, "mailto:") == "" {
			return ErrWebPushInvalidConfig
		}
	case strings.HasPrefix(subject, "https://"):
		if stringAfterPrefix(subject, "https://") == "" {
			return ErrWebPushInvalidConfig
		}
	default:
		return ErrWebPushInvalidConfig
	}
	publicBytes, err := decodeVAPIDKey(publicKey)
	if err != nil || len(publicBytes) != 65 || publicBytes[0] != 0x04 {
		return ErrWebPushInvalidConfig
	}
	privateBytes, err := decodeVAPIDKey(privateKey)
	if err != nil || len(privateBytes) != 32 {
		return ErrWebPushInvalidConfig
	}
	curve := elliptic.P256()
	x, y := elliptic.Unmarshal(curve, publicBytes)
	if x == nil || y == nil || !curve.IsOnCurve(x, y) {
		return ErrWebPushInvalidConfig
	}
	expectedX, expectedY := curve.ScalarBaseMult(privateBytes)
	if expectedX.Cmp(x) != 0 || expectedY.Cmp(y) != 0 {
		return ErrWebPushInvalidConfig
	}
	if c.TTL < 0 || c.TTL > maxWebPushTTL {
		return ErrWebPushInvalidConfig
	}
	return nil
}

func stringAfterPrefix(value, prefix string) string {
	if !strings.HasPrefix(value, prefix) {
		return ""
	}
	return strings.TrimSpace(strings.TrimPrefix(value, prefix))
}

// WebPushSubscription is the encrypted payload destination read from the
// server-side subscription row. It is never serialized to a client.
type WebPushSubscription struct {
	Endpoint  string
	P256DHKey string
	AuthKey   string
}

type WebPushResponse struct {
	StatusCode int
}

// WebPushTransport sends one RFC 8030 notification. Implementations must not
// log endpoint, key material or payload contents.
type WebPushTransport interface {
	Send(context.Context, WebPushSubscription, []byte) (WebPushResponse, error)
}

// WebPushSendOptions carries the per-send RFC 8030 options. TTL is bounded to
// the transaction-reminder lateness window and Topic is an opaque
// URL-safe collapse key derived from a random job ID; neither value may
// carry owner, endpoint or financial content.
type WebPushSendOptions struct {
	TTL   int
	Topic string
}

// WebPushOptionsTransport is the narrow optional per-send extension of
// WebPushTransport. The existing Send method and daily reminder behavior are
// unchanged: only senders that need a per-notification TTL and Topic implement
// it, and every implementation validates the options before any request.
type WebPushOptionsTransport interface {
	SendWithOptions(context.Context, WebPushSubscription, []byte, WebPushSendOptions) (WebPushResponse, error)
}

// ValidateWebPushSendOptions proves a per-send TTL inside 1..900 seconds and
// an opaque Topic of at most 32 URL-safe characters before any provider call.
func ValidateWebPushSendOptions(options WebPushSendOptions) error {
	if options.TTL < WebPushSendMinTTL || options.TTL > WebPushSendMaxTTL {
		return ErrWebPushInvalidTTL
	}
	if options.Topic == "" || len(options.Topic) > MaxWebPushTopicLength {
		return ErrWebPushInvalidTopic
	}
	for _, char := range options.Topic {
		switch {
		case char >= 'a' && char <= 'z',
			char >= 'A' && char <= 'Z',
			char >= '0' && char <= '9',
			char == '-', char == '_', char == '.', char == '~':
		default:
			return ErrWebPushInvalidTopic
		}
	}
	return nil
}

type webPushTransport struct {
	client     *http.Client
	subject    string
	publicKey  string
	privateKey string
	ttl        int
}

// NewWebPushTransport builds a sender whose HTTP transport pins the resolved
// public address, so the connection cannot be re-pointed at a private host
// between validation and send, and refuses redirects.
func NewWebPushTransport(cfg WebPushConfig) (WebPushTransport, error) {
	cfg.VAPIDPublicKey = strings.TrimSpace(cfg.VAPIDPublicKey)
	cfg.VAPIDPrivateKey = strings.TrimSpace(cfg.VAPIDPrivateKey)
	cfg.Subject = strings.TrimSpace(cfg.Subject)
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	ttl := cfg.TTL
	if ttl == 0 {
		ttl = defaultWebPushTTL
	}
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = defaultWebPushTimeout
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           newPinnedPublicDialer(dialer).DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: timeout,
		MaxIdleConns:          4,
		MaxIdleConnsPerHost:   2,
		IdleConnTimeout:       30 * time.Second,
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12},
	}
	return &webPushTransport{
		client: &http.Client{
			Transport: transport,
			Timeout:   timeout,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		subject:    strings.TrimPrefix(cfg.Subject, "mailto:"),
		publicKey:  cfg.VAPIDPublicKey,
		privateKey: cfg.VAPIDPrivateKey,
		ttl:        ttl,
	}, nil
}

func (t *webPushTransport) Send(ctx context.Context, subscription WebPushSubscription, payload []byte) (WebPushResponse, error) {
	if t == nil || t.client == nil {
		return WebPushResponse{}, ErrWebPushInvalidConfig
	}
	response, err := webpush.SendNotificationWithContext(ctx, payload, &webpush.Subscription{
		Endpoint: subscription.Endpoint,
		Keys: webpush.Keys{
			P256dh: subscription.P256DHKey,
			Auth:   subscription.AuthKey,
		},
	}, &webpush.Options{
		HTTPClient:      t.client,
		Subscriber:      t.subject,
		TTL:             t.ttl,
		Urgency:         webpush.UrgencyNormal,
		VAPIDPublicKey:  t.publicKey,
		VAPIDPrivateKey: t.privateKey,
	})
	if err != nil {
		return WebPushResponse{}, err
	}
	if response == nil {
		return WebPushResponse{}, errors.New("web push provider returned no response")
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 2048))
		_ = response.Body.Close()
	}()
	return WebPushResponse{StatusCode: response.StatusCode}, nil
}

// SendWithOptions sends one notification with a per-send TTL and opaque
// Topic while reusing the pinned public-only HTTP transport. Invalid options
// fail before any request; the payload and options must not be logged.
func (t *webPushTransport) SendWithOptions(ctx context.Context, subscription WebPushSubscription, payload []byte, options WebPushSendOptions) (WebPushResponse, error) {
	if t == nil || t.client == nil {
		return WebPushResponse{}, ErrWebPushInvalidConfig
	}
	if err := ValidateWebPushSendOptions(options); err != nil {
		return WebPushResponse{}, err
	}
	response, err := webpush.SendNotificationWithContext(ctx, payload, &webpush.Subscription{
		Endpoint: subscription.Endpoint,
		Keys: webpush.Keys{
			P256dh: subscription.P256DHKey,
			Auth:   subscription.AuthKey,
		},
	}, &webpush.Options{
		HTTPClient:      t.client,
		Subscriber:      t.subject,
		TTL:             options.TTL,
		Topic:           options.Topic,
		Urgency:         webpush.UrgencyNormal,
		VAPIDPublicKey:  t.publicKey,
		VAPIDPrivateKey: t.privateKey,
	})
	if err != nil {
		return WebPushResponse{}, err
	}
	if response == nil {
		return WebPushResponse{}, errors.New("web push provider returned no response")
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 2048))
		_ = response.Body.Close()
	}()
	return WebPushResponse{StatusCode: response.StatusCode}, nil
}

// publicPinnedDialer resolves a push-service hostname once and connects to a
// verified public literal. Keeping the request URL hostname unchanged means
// TLS still validates the provider certificate and SNI.

var _ WebPushOptionsTransport = (*webPushTransport)(nil)

type publicPinnedDialer struct {
	dialer *net.Dialer
	lookup func(context.Context, string) ([]net.IPAddr, error)
}

func newPinnedPublicDialer(dialer *net.Dialer) publicPinnedDialer {
	return publicPinnedDialer{
		dialer: dialer,
		lookup: func(ctx context.Context, host string) ([]net.IPAddr, error) {
			return net.DefaultResolver.LookupIPAddr(ctx, host)
		},
	}
}

func (d publicPinnedDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || host == "" || port == "" {
		return nil, ErrWebPushUnsafeDestination
	}
	ips := make([]net.IP, 0, 2)
	if literal := net.ParseIP(host); literal != nil {
		ips = append(ips, literal)
	} else {
		resolved, lookupErr := d.lookup(ctx, host)
		if lookupErr != nil {
			return nil, lookupErr
		}
		for _, address := range resolved {
			ips = append(ips, address.IP)
		}
	}
	if len(ips) == 0 {
		return nil, ErrWebPushUnsafeDestination
	}
	for _, ip := range ips {
		if !IsPublicWebPushDestination(ip) {
			return nil, ErrWebPushUnsafeDestination
		}
	}
	var lastErr error
	for _, ip := range ips {
		conn, dialErr := d.dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	if lastErr == nil {
		lastErr = ErrWebPushUnsafeDestination
	}
	return nil, lastErr
}

// IsPublicWebPushDestination rejects loopback, private, link-local, multicast,
// unspecified and other non-routable ranges before a connection is made.
func IsPublicWebPushDestination(ip net.IP) bool {
	if ip == nil || !ip.IsGlobalUnicast() || ip.IsLoopback() || ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	for _, network := range unsafeWebPushDestinations {
		if network.Contains(ip) {
			return false
		}
	}
	return true
}

var unsafeWebPushDestinations = func() []*net.IPNet {
	cidrs := []string{
		"0.0.0.0/8",
		"100.64.0.0/10",
		"192.0.0.0/24",
		"198.18.0.0/15",
		"240.0.0.0/4",
	}
	result := make([]*net.IPNet, 0, len(cidrs))
	for _, cidr := range cidrs {
		_, network, err := net.ParseCIDR(cidr)
		if err == nil {
			result = append(result, network)
		}
	}
	return result
}()

func decodeVAPIDKey(value string) ([]byte, error) {
	if value == "" || len(value) > 512 {
		return nil, ErrWebPushInvalidConfig
	}
	if decoded, err := base64.URLEncoding.DecodeString(value); err == nil {
		return decoded, nil
	}
	if decoded, err := base64.RawURLEncoding.DecodeString(value); err == nil {
		return decoded, nil
	}
	return nil, ErrWebPushInvalidConfig
}
