import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { finalize } from 'rxjs';

import { CurrentUser } from '@core/auth/current-user';
import { Session } from '@core/auth/session';
import { environment } from '@environments/environment';

@Component({
  selector: 'app-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings.html',
})
export class Settings {
  private readonly http = inject(HttpClient);
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly user = inject(CurrentUser).user;
  protected readonly signingOut = signal(false);

  /** Revokes the token on the server, then forgets it here, even if the server could not be reached. */
  protected signOut(): void {
    this.signingOut.set(true);
    this.http
      .post(`${environment.apiUrl}/api/v1/auth/sign-out`, null)
      .pipe(
        finalize(() => {
          this.session.end();
          void this.router.navigate(['/login']);
        }),
      )
      .subscribe({ error: () => undefined });
  }
}
