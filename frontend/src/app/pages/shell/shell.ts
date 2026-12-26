import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LucideBike, LucideBluetooth, LucideHistory, LucideRoute, LucideSettings, LucideShieldCheck, LucideUsers } from '@lucide/angular';

import { HealthService } from '@core/api';
import { CurrentUser } from '@core/auth/current-user';
import { Pending } from '@pages/friends/pending';
import { JoinRide } from '@pages/ride/live-ride';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, JoinRide, RouterLink, RouterLinkActive, LucideBike, LucideBluetooth, LucideHistory, LucideRoute, LucideSettings, LucideShieldCheck, LucideUsers],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shell.html',
})
export class Shell {
  private readonly user = inject(CurrentUser).user;
  /** The Admin link shows to riders whose roles grant any admin permission. */
  protected readonly isAdmin = computed(() => (this.user.value()?.permissions ?? []).some((p) => p === '*' || p.startsWith('admin.')));
  /** Friend requests and group-ride invites waiting for an answer. */
  private readonly counts = inject(Pending).counts;
  protected readonly pending = computed(() => {
    const c = this.counts.value();
    return c ? c.friendRequests + c.groupRides : 0;
  });
  private readonly api = inject(HealthService);
  protected readonly health = rxResource({ stream: () => this.api.getHealth() });
  protected readonly serverState = computed(() => {
    const status = this.health.status();
    return status === 'resolved' ? 'online' : status === 'error' ? 'offline' : 'checking';
  });
}
