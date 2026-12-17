import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { AuthService } from '@core/api';
import { Session } from '@core/auth/session';

import { environment } from '@environments/environment';

/** Why the backend sent the rider back here (see auth.StravaCallback). */
const ERRORS: Record<string, string> = {
  denied: 'Strava access was not granted. Connect again and choose Authorize to sign in.',
  'signups-closed': 'New sign-ups are closed. Ask the owner of this Bicyclette to open them, then try again.',
  expired: 'Your sign-in expired. Connect with Strava again.',
  failed: 'Strava could not be reached to sign you in. Try again in a moment.',
};

@Component({
  selector: 'app-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  templateUrl: './login.html',
})
export class Login {
  /** ?error= query parameter, bound by the router. */
  readonly error = input<string>();

  protected readonly message = computed(() => {
    const code = this.error();
    return code ? (ERRORS[code] ?? ERRORS['failed']) : null;
  });
  protected readonly stravaLogin = `${environment.apiUrl}/api/v1/auth/strava/login`;

  private readonly api = inject(AuthService);
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly username = signal('');
  protected readonly password = signal('');
  protected readonly signingIn = signal(false);
  protected readonly passwordError = signal<string | null>(null);

  protected signInWithPassword(): void {
    this.signingIn.set(true);
    this.passwordError.set(null);
    this.api.passwordLogin({ username: this.username(), password: this.password() }).subscribe({
      next: ({ token, mustChangePassword }) => {
        this.session.start(token);
        void this.router.navigate([mustChangePassword ? '/change-password' : '/ride']);
      },
      error: (e: { status?: number }) => {
        this.signingIn.set(false);
        this.passwordError.set(
          e.status === 401 ? 'Wrong username or password.' : e.status === 429 ? 'Too many attempts. Wait a minute, then try again.' : 'Signing in failed. Try again in a moment.',
        );
      },
    });
  }
}
