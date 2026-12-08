package usecase

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strings"
	"time"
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

var unsafeDestinationRanges = func() []*net.IPNet {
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
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 2048 {
		return "", "", ErrWebPushEndpointInvalid
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil ||
		parsed.Fragment != "" || parsed.RawFragment != "" || parsed.Opaque != "" || parsed.Path == "" {
		return "", "", ErrWebPushEndpointInvalid
	}
	if port := parsed.Port(); port != "" && port != "443" {
		return "", "", ErrWebPushEndpointInvalid
	}
	host := strings.TrimSuffix(strings.ToLower(parsed.Hostname()), ".")
	if host == "" || net.ParseIP(host) != nil {
		return "", "", ErrWebPushEndpointInvalid
	}
	allowed := v.AllowedHosts
	if len(allowed) == 0 {
		allowed = defaultWebPushServiceHosts
	}
	if !webPushHostAllowed(host, allowed) {
		return "", "", ErrWebPushEndpointInvalid
	}
	ips, err := v.resolve(ctx, host)
	if err != nil || len(ips) == 0 {
		return "", "", ErrWebPushEndpointInvalid
	}
	for _, ip := range ips {
		if unsafeWebPushDestination(ip) {
			return "", "", ErrWebPushEndpointInvalid
		}
	}
	parsed.Host = host
	return parsed.String(), host, nil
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
	if ip == nil || !ip.IsGlobalUnicast() || ip.IsLoopback() || ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	for _, network := range unsafeDestinationRanges {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}
