import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { LucideArrowLeft } from '@lucide/angular';

import { AuthService } from '@core/api';
import { AuthConfigService } from '@core/auth/auth-config';
import { Session } from '@core/auth/session';
import { environment } from '@environments/environment';

/** Why the backend sent the rider back here (see auth.Callback). */
const ERRORS: Record<string, string> = {
  denied: 'Access was not granted. Sign in again and choose Authorize.',
  'signups-closed': 'No Bicyclette account uses this sign-in, and new accounts cannot be created with it. Sign in another way, or ask the owner of this Bicyclette.',
  'provider-disabled': 'This way of signing in is turned off. Choose another one.',
  'role-denied': 'Your account at the sign-in provider is not allowed to use this Bicyclette. Ask its owner for access.',
  'roles-missing': 'The sign-in provider did not send your roles, so you were not signed in. Ask the owner of this Bicyclette to check the single sign-on settings.',
  'provider-unavailable': 'The sign-in provider could not be reached. Try again in a moment.',
  blocked: 'This account is blocked. Ask the owner of this Bicyclette.',
  expired: 'Your sign-in expired. Sign in again.',
  failed: 'Signing you in failed. Try again in a moment.',
};

@Component({
  selector: 'app-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, LucideArrowLeft],
  templateUrl: './login.html',
})
export class Login {
  /** ?error= query parameter, bound by the router. */
  readonly error = input<string>();

  protected readonly config = inject(AuthConfigService).config;
  protected readonly message = computed(() => {
    const code = this.error();
    return code ? (ERRORS[code] ?? ERRORS['failed']) : null;
  });
  protected readonly sso = computed(() => this.config.value()?.signIn.find((p) => p.id === 'oidc'));
  protected readonly strava = computed(() => this.config.value()?.signIn.some((p) => p.id === 'strava') ?? false);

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
    this.api
      .passwordLogin({ username: this.username(), password: this.password() })
      .subscribe({
        next: () => {
          this.session.start();
          void this.router.navigate(['/ride']);
        },
        error: (e: { status?: number }) => {
          this.signingIn.set(false);
          this.passwordError.set(e.status === 401 ? 'Wrong username or password.' : e.status === 403 ? ERRORS['blocked'] : e.status === 429 ? 'Too many attempts. Wait 15 minutes, then try again.' : 'Signing in failed. Try again in a moment.');
        },
      });
  }

  protected loginUrl(provider: string): string {
    return `${environment.apiUrl}/api/v1/auth/${provider}/login`;
  }
}
