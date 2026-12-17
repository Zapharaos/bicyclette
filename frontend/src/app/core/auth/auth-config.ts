import { Injectable, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { AuthService } from '@core/api';

/** The sign-in providers the server offers. Public: the login page needs it. */
@Injectable({ providedIn: 'root' })
export class AuthConfigService {
  private readonly api = inject(AuthService);
  readonly config = rxResource({ stream: () => this.api.authConfig() });
}
