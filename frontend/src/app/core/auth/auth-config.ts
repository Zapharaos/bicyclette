import { Injectable } from '@angular/core';
import { httpResource } from '@angular/common/http';

import { environment } from '@environments/environment';
import { AuthConfig } from './user';

/** The sign-in providers the server offers. Public: the login page needs it. */
@Injectable({ providedIn: 'root' })
export class AuthConfigService {
  readonly config = httpResource<AuthConfig>(() => `${environment.apiUrl}/api/v1/auth/config`);
}
