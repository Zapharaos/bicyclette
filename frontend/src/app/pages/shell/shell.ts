import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LucideBike, LucideRoute, LucideSettings, LucideShieldCheck } from '@lucide/angular';

import { CurrentUser } from '@core/auth/current-user';
import { environment } from '@environments/environment';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, LucideBike, LucideRoute, LucideSettings, LucideShieldCheck],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shell.html',
})
export class Shell {
  private readonly user = inject(CurrentUser).user;
  /** The Admin link shows to riders whose roles grant any admin permission. */
  protected readonly isAdmin = computed(() => (this.user.value()?.permissions ?? []).some((p) => p === '*' || p.startsWith('admin.')));
  protected readonly health = httpResource.text(() => `${environment.apiUrl}/api/v1/health`);
  protected readonly serverState = computed(() => {
    const status = this.health.status();
    return status === 'resolved' ? 'online' : status === 'error' ? 'offline' : 'checking';
  });
}
