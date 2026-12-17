import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';

import { AuthService } from '@core/api';
import { CurrentUser } from '@core/auth/current-user';
import { Session } from '@core/auth/session';

@Component({
  selector: 'app-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  templateUrl: './settings.html',
})
export class Settings {
  private readonly api = inject(AuthService);
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly user = inject(CurrentUser).user;
  protected readonly signingOut = signal(false);

  /** Revokes the token on the server, then forgets it here, even if the server could not be reached. */
  protected signOut(): void {
    this.signingOut.set(true);
    this.api
      .signOut()
      .pipe(
        finalize(() => {
          this.session.end();
          void this.router.navigate(['/login']);
        }),
      )
      .subscribe({ error: () => undefined });
  }
}
