import { Injectable, inject } from '@angular/core';
import { httpResource } from '@angular/common/http';

import { environment } from '@environments/environment';
import { Session } from './session';
import { User } from './user';

/** The signed-in rider, loaded once per session. */
@Injectable({ providedIn: 'root' })
export class CurrentUser {
  private readonly session = inject(Session);

  readonly user = httpResource<User>(() => (this.session.signedIn() ? `${environment.apiUrl}/api/v1/user/me` : undefined));
}
