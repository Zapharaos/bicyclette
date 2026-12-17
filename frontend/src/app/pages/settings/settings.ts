import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';

import { CurrentUser } from '@core/auth/current-user';
import { Session } from '@core/auth/session';

@Component({
  selector: 'app-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings.html',
})
export class Settings {
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly user = inject(CurrentUser).user;

  protected signOut(): void {
    this.session.end();
    void this.router.navigate(['/login']);
  }
}
