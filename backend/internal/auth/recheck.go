package auth

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/google/uuid"
	"go.uber.org/zap"
	"golang.org/x/oauth2"
)

// recheckEvery is how long someone removed at the provider keeps their session, when offline_access is asked.
const recheckEvery = 15 * time.Minute

// offlineAccess: the provider hands out a refresh token that lasts, so sessions can be checked again with it.
// Without that scope some hand out one that dies within minutes, which would sign people out all the time.
func (o OIDCSettings) offlineAccess() bool { return slices.Contains(o.Scopes, "offline_access") }

// recheck asks the provider, now and then, whether an SSO rider may still come in. It does not hold the
// request up: a ride must not stall on a slow provider. The answer counts from the next request.
func (a *Auth) recheck(ctx context.Context, userID uuid.UUID) {
	id, due, err := a.users.DueForRecheck(ctx, userID, recheckEvery)
	if err != nil {
		zap.L().Error("SSO recheck: due", zap.Error(err))
	}
	if !due || err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	go func() {
		defer cancel()
		if err := a.recheckNow(ctx, id); err != nil { // the provider is down, say: the session goes on
			zap.L().Warn("SSO recheck", zap.String("user", userID.String()), zap.Error(err))
		}
	}()
}

func (a *Auth) recheckNow(ctx context.Context, id users.Identity) error {
	s, err := a.current(ctx)
	if err != nil || !s.OIDC.usable() || !s.OIDC.offlineAccess() {
		return err
	}
	refresh, err := a.sealer.open(id.RefreshToken)
	if err != nil {
		return err
	}
	tok, err := a.oidc.refresh(ctx, s.OIDC, refresh)
	var refused *oauth2.RetrieveError
	if errors.As(err, &refused) && refused.ErrorCode == "invalid_grant" {
		zap.L().Info("SSO access withdrawn: sessions ended", zap.String("user", id.UserID.String()))
		return a.users.EndSSOSessions(ctx, id, time.Now())
	} else if err != nil {
		return err
	}
	if tok.RefreshToken != refresh { // each one may work only once: keep the new one before anything can fail
		sealed, err := a.sealer.seal(tok.RefreshToken)
		if err != nil {
			return err
		}
		if err := a.users.ReplaceRefreshToken(ctx, id, sealed); err != nil {
			return err
		}
		id.RefreshToken = sealed
	}
	acc, err := a.oidc.refreshed(ctx, s.OIDC, tok, id.Subject)
	if errors.Is(err, reasonError("role-denied")) {
		zap.L().Info("SSO role withdrawn: sessions ended", zap.String("user", id.UserID.String()))
		return a.users.EndSSOSessions(ctx, id, time.Now())
	} else if err != nil {
		return err
	}
	return a.syncRoles(ctx, id.UserID, acc, s.OIDC)
}

// syncRoles gives the rider the roles the provider maps: it is the source of truth for them.
func (a *Auth) syncRoles(ctx context.Context, userID uuid.UUID, acc externalAccount, s OIDCSettings) error {
	managed, granted := mapRoles(acc.roles, s)
	if len(managed) == 0 || a.store == nil {
		return nil
	}
	if !acc.rolesSent {
		// Nothing sent is not "no roles", but some providers leave the claim out for people without any.
		// So it only matters to someone who would lose a role: they keep it, and do not get in.
		loses, err := a.store.LosesRoles(ctx, userID, managed)
		if err == nil && loses {
			err = reasonError("roles-missing")
		}
		return err
	}
	err := a.store.SyncRoles(ctx, userID, managed, granted)
	if errors.Is(err, ErrLastSuperadmin) {
		zap.L().Warn("SSO role sync: roles kept", zap.String("user", userID.String()), zap.Error(err))
		return nil
	}
	return err
}
