package router

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/Zapharaos/bicyclette/backend/internal/admin"
	"github.com/Zapharaos/bicyclette/backend/internal/auth"
	"github.com/Zapharaos/bicyclette/backend/internal/friends"
	"github.com/Zapharaos/bicyclette/backend/internal/grouprides"
	"github.com/Zapharaos/bicyclette/backend/internal/handlers"
	"github.com/Zapharaos/bicyclette/backend/internal/routes"
	"github.com/Zapharaos/bicyclette/backend/internal/users"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
	"github.com/go-chi/httprate"
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

type Router struct {
	Router *chi.Mux
}

// New builds the API. ping reports whether the database answers.
func New(ping func(context.Context) error, a *auth.Auth, store users.Store, adm *admin.Store, rts *routes.Store, fr *friends.Store, gr *grouprides.Store) *Router {
	r := chi.NewRouter()

	// A good base middleware stack
	r.Use(middleware.RequestID)
	// Resolve the client IP with an explicit trust model: X-Forwarded-For is only honoured for the
	// configured number of trusted proxies, otherwise the TCP remote address is used (not spoofable).
	if n := viper.GetInt("http_server.api.trusted_proxies"); n > 0 {
		r.Use(middleware.ClientIPFromXFFTrustedProxies(n))
	} else {
		r.Use(middleware.ClientIPFromRemoteAddr)
	}
	r.Use(middleware.Recoverer)

	r.Use(zapChiLogger(zap.L(), "router"))

	// Signal through ctx.Done() that the request has timed out.
	r.Use(middleware.Timeout(60 * time.Second))

	if viper.GetBool("cors.enabled") {
		r.Use(cors.Handler(cors.Options{
			AllowedOrigins:   viper.GetStringSlice("cors.allowed_origins"),
			AllowedMethods:   viper.GetStringSlice("cors.allowed_methods"),
			AllowedHeaders:   viper.GetStringSlice("cors.allowed_headers"),
			ExposedHeaders:   []string{"Link"},
			AllowCredentials: viper.GetBool("cors.allow_credentials"),
			MaxAge:           viper.GetInt("cors.max_age"),
		}))
		zap.L().Info("CORS enabled with origins", zap.Strings("allowed_origins", viper.GetStringSlice("cors.allowed_origins")))
	} else {
		zap.L().Info("CORS disabled")
	}

	// The session is in a cookie, which the browser adds by itself: only our own pages may change anything.
	// SameSite=Strict lets the other apps of the same domain through; this does not.
	origins := http.NewCrossOriginProtection()
	if u, err := url.Parse(viper.GetString("app.base_url")); err == nil && u.Host != "" {
		if err := origins.AddTrustedOrigin(u.Scheme + "://" + u.Host); err != nil {
			zap.L().Warn("app.base_url is not a usable origin", zap.Error(err))
		}
	}

	r.Route("/api/v1", func(r chi.Router) {
		r.Use(origins.Handler)
		r.Use(middleware.Compress(5)) // tracks are long JSON, about ten times smaller compressed
		r.Get("/health", handlers.GetHealth(ping))

		// Sign-in. Rate-limited per IP: each call starts or finishes an OAuth round trip.
		r.Route("/auth", func(r chi.Router) {
			// Keyed on the client IP resolved above (behind the trusted proxies, or the TCP peer); IPv6 by /64.
			r.Use(httprate.LimitBy(30, time.Minute, func(r *http.Request) (string, error) {
				return httprate.CanonicalizeIP(middleware.GetClientIP(r.Context())), nil
			}))
			r.Get("/config", a.Config)
			r.Get("/{provider}/login", a.Login)
			r.Get("/{provider}/callback", a.Callback)
			r.Post("/exchange", a.Exchange)
			r.Post("/password/login", a.PasswordLogin)
		})

		// Signed-in rider only.
		r.Group(func(r chi.Router) {
			r.Use(a.Middleware)
			r.Get("/user/me", handlers.GetMe(store, adm))
			r.Put("/user/me", handlers.UpdateMe(store))
			r.Post("/auth/sign-out", a.SignOut)
			r.Post("/auth/{provider}/link", a.Link)
			r.Delete("/user/identities/{provider}", a.Unlink)
			r.Put("/user/password", a.ChangePassword)

			r.Get("/user/pending", fr.GetPending)
			r.Get("/friends", fr.ListFriends)
			r.Post("/friends", fr.RequestFriend)
			r.Post("/friends/{id}/accept", fr.AcceptFriend)
			r.Delete("/friends/{id}", fr.RemoveFriend)

			r.Post("/group-rides", gr.CreateGroupRide)
			r.Get("/group-rides/invites", gr.ListInvites)
			r.Post("/group-rides/{id}/join", gr.JoinGroupRide)
			r.Post("/group-rides/{id}/decline", gr.DeclineGroupRide)
			r.Post("/group-rides/{id}/start", gr.StartGroupRide)
			r.Post("/group-rides/{id}/position", gr.PostPosition)

			r.Get("/routes", rts.ListRoutes)
			r.Post("/routes", rts.ImportRoute)
			r.Get("/routes/{id}", rts.GetRoute)
			r.Delete("/routes/{id}", rts.DeleteRoute)
			r.Post("/routes/{id}/copy", rts.CopyRoute)
			r.Get("/routes/{id}/ghosts", rts.ListGhosts)
			r.Get("/rides", rts.ListRides)
			r.Get("/rides/stats", rts.GetRideStats)
			r.Get("/rides/friends", rts.ListFriendRides)
			r.Post("/rides", rts.SaveRide)
			r.Get("/rides/live", rts.GetLiveRide)
			r.Put("/rides/live", rts.ShareLiveRide)
			r.Post("/rides/live/commands", rts.CommandLiveRide)
			r.Delete("/rides/{id}", rts.DeleteRide)
			r.Post("/rides/steps/tcx", routes.ExportStep)
			r.Post("/rides/steps/strava", routes.UploadStepToStrava(a))
			r.Get("/rides/{id}/tcx", rts.ExportRide)
			r.Get("/rides/{id}/steps", rts.ListSteps)
			r.Get("/rides/{id}/ghost", rts.GetGhost)
			r.Post("/rides/{id}/steps/{n}/merge", rts.MergeSteps)
			r.Post("/rides/{id}/strava", rts.UploadToStrava(a))

			// Admin panel: each route needs its permission.
			r.Route("/admin", func(r chi.Router) {
				r.With(adm.Require("admin.users.list")).Get("/users", adm.ListRiders)
				r.With(adm.Require("admin.users.roles.update")).Put("/users/{id}/roles", adm.UpdateRiderRoles)
				r.With(adm.Require("admin.users.block")).Put("/users/{id}/blocked", adm.BlockRider)
				r.With(adm.Require("admin.roles.list")).Get("/roles", adm.ListRoles)
				r.With(adm.Require("admin.roles.list")).Get("/permissions", adm.ListPermissions)
				r.With(adm.Require("admin.roles.update")).Post("/roles", adm.CreateRole)
				r.With(adm.Require("admin.roles.update")).Put("/roles/{id}", adm.UpdateRole)
				r.With(adm.Require("admin.roles.update")).Delete("/roles/{id}", adm.RemoveRole)
				r.With(adm.Require("admin.settings.update")).Get("/settings/sign-in", a.GetSwitches)
				r.With(adm.Require("admin.settings.update")).Put("/settings/sign-in", a.SetSwitches)
				// These settings decide who becomes superadmin, so only a superadmin has them.
				r.With(adm.Require("*")).Get("/settings/sso", a.GetSSO)
				r.With(adm.Require("*")).Put("/settings/sso", a.SetSSO)
				// Their redirect URL gets the sign-in codes: whoever changes it could sign in as anyone linked.
				r.With(adm.Require("*")).Get("/settings/strava", a.GetStravaApp)
				r.With(adm.Require("*")).Put("/settings/strava", a.SetStravaApp)
			})
		})
	})

	return &Router{Router: r}
}

// PrintAllRoutes prints all routes to the console
func (router *Router) PrintAllRoutes() {
	walkFunc := func(method string, route string, handler http.Handler, middlewares ...func(http.Handler) http.Handler) error {
		fmt.Printf("%s %s\n", method, route)
		return nil
	}

	if err := chi.Walk(router.Router, walkFunc); err != nil {
		fmt.Printf("Logging err: %s\n", err.Error())
	}
}
