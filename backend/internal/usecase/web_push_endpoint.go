package usecase

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/mypocket/backend/internal/infrastructure/push"
)

var ErrWebPushEndpointInvalid = errors.New("web push endpoint is invalid")

// Documented Web Push service hosts. Browser push endpoints are not arbitrary
// URLs; keeping this allowlist explicit rejects SSRF targets such as the
// metadata service, loopback or an owner-controlled host.
var defaultWebPushServiceHosts = []string{
	"fcm.googleapis.com",
	"updates.push.services.mozilla.com",
	"web.push.apple.com",
	"notify.windows.com",
}

// WebPushEndpointValidator validates untrusted subscription endpoints before
// they are persisted. Delivery code must still refuse redirects; this layer
// only proves the destination host is an allowed public push service.
type WebPushEndpointValidator struct {
	AllowedHosts []string
	Resolve      func(context.Context, string) ([]net.IP, error)
}

func NewWebPushEndpointValidator() WebPushEndpointValidator {
	return WebPushEndpointValidator{AllowedHosts: append([]string(nil), defaultWebPushServiceHosts...)}
}

// Validate returns the normalized endpoint and host. Callers must store both
// server-side and never return the endpoint or keys to a browser.
func (v WebPushEndpointValidator) Validate(ctx context.Context, raw string) (string, string, error) {
	normalized, host, _, err := v.ValidateWithIPs(ctx, raw)
	return normalized, host, err
}

// ValidateWithIPs is the send-time variant: it returns the exact public
// addresses that passed validation so the HTTP client can pin them instead of
// resolving the hostname a second time (a DNS-rebinding window).
func (v WebPushEndpointValidator) ValidateWithIPs(ctx context.Context, raw string) (string, string, []net.IP, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 2048 {
		return "", "", nil, ErrWebPushEndpointInvalid
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil ||
		parsed.Fragment != "" || parsed.RawFragment != "" || parsed.Opaque != "" || parsed.Path == "" {
		return "", "", nil, ErrWebPushEndpointInvalid
	}
	if port := parsed.Port(); port != "" && port != "443" {
		return "", "", nil, ErrWebPushEndpointInvalid
	}
	host := strings.TrimSuffix(strings.ToLower(parsed.Hostname()), ".")
	if host == "" || net.ParseIP(host) != nil {
		return "", "", nil, ErrWebPushEndpointInvalid
	}
	allowed := v.AllowedHosts
	if len(allowed) == 0 {
		allowed = defaultWebPushServiceHosts
	}
	if !webPushHostAllowed(host, allowed) {
		return "", "", nil, ErrWebPushEndpointInvalid
	}
	ips, err := v.resolve(ctx, host)
	if err != nil || len(ips) == 0 {
		return "", "", nil, ErrWebPushEndpointInvalid
	}
	for _, ip := range ips {
		if unsafeWebPushDestination(ip) {
			return "", "", nil, ErrWebPushEndpointInvalid
		}
	}
	parsed.Host = host
	return parsed.String(), host, append([]net.IP(nil), ips...), nil
}

func (v WebPushEndpointValidator) resolve(ctx context.Context, host string) ([]net.IP, error) {
	if v.Resolve != nil {
		return v.Resolve(ctx, host)
	}
	lookupCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	return net.DefaultResolver.LookupIP(lookupCtx, "ip", host)
}

func webPushHostAllowed(host string, allowed []string) bool {
	for _, candidate := range allowed {
		candidate = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(candidate)), ".")
		if candidate == "" {
			continue
		}
		if host == candidate || strings.HasSuffix(host, "."+candidate) {
			return true
		}
	}
	return false
}

func unsafeWebPushDestination(ip net.IP) bool {
	return !push.IsPublicWebPushDestination(ip)
}
