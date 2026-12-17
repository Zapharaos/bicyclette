import { Injectable, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { UserService } from '@core/api';
import { Session } from './session';

/** The signed-in rider, loaded once per session. */
@Injectable({ providedIn: 'root' })
export class CurrentUser {
  private readonly session = inject(Session);
  private readonly api = inject(UserService);

  readonly user = rxResource({
    params: () => (this.session.signedIn() ? this.session.token() : undefined),
    stream: () => this.api.getMe(),
  });
}
