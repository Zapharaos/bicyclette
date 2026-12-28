package auth

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"syscall"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"go.uber.org/zap"
)

// carrierNAT is private too, though netip does not say so (Tailscale uses it).
var carrierNAT = netip.MustParsePrefix("100.64.0.0/10")

// pictureClient only reaches public addresses, checked after the name is resolved: people choose their
// picture's address at the provider, and it must not make this server call its own network.
var pictureClient = &http.Client{
	Timeout: 5 * time.Second,
	Transport: &http.Transport{DialContext: (&net.Dialer{Control: func(_, address string, _ syscall.RawConn) error {
		if at, err := netip.ParseAddrPort(address); err != nil || !publicAddr(at.Addr()) {
			return errors.New("not a public address")
		}
		return nil
	}}).DialContext},
	CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if r.URL.Scheme != "https" || len(via) > 3 {
			return errors.New("redirect refused")
		}
		return nil
	},
}

func publicAddr(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !carrierNAT.Contains(ip)
}

// fetchPicture copies a provider's picture into a data URL, "" when it cannot: the app then shows initials.
func fetchPicture(ctx context.Context, link string) string {
	if !strings.HasPrefix(link, "https://") {
		return ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil) //nolint:gosec // G704: pictureClient refuses private addresses
	if err != nil {
		return ""
	}
	res, err := pictureClient.Do(req) //nolint:gosec // G704: same
	if err != nil {
		zap.L().Info("Provider picture not copied", zap.Error(err))
		return ""
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, users.MaxAvatarURL)) // embedded, a picture this long is refused
	if err != nil || res.StatusCode != http.StatusOK {
		return ""
	}
	return users.AvatarFrom(raw)
}
