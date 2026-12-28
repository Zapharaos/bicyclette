package users

import (
	"encoding/base64"
	"net/http"
	"slices"
	"strings"
)

// MaxAvatarURL fits a 256 px picture as a data URL, which the app makes before sending.
const MaxAvatarURL = 200 << 10

// ValidAvatar accepts none, or an embedded picture that really is what it says. Links are refused:
// whoever hosts one would see the IP address of every rider it is shown to.
func ValidAvatar(a string) bool {
	if a == "" {
		return true
	}
	kind, data, _ := strings.Cut(a, ";base64,")
	if len(a) > MaxAvatarURL || !slices.Contains([]string{"data:image/png", "data:image/jpeg", "data:image/webp"}, kind) {
		return false
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	return err == nil && "data:"+http.DetectContentType(raw) == kind
}

// AvatarFrom embeds a picture, or answers "" when it is not one ValidAvatar accepts.
func AvatarFrom(raw []byte) string {
	if a := "data:" + http.DetectContentType(raw) + ";base64," + base64.StdEncoding.EncodeToString(raw); ValidAvatar(a) {
		return a
	}
	return ""
}
