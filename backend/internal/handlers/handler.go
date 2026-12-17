package handlers

import "net/http"

// GetHealth reports that the server is up.
func GetHealth(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
}
