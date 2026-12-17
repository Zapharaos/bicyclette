import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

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
}
