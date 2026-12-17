import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LucideBike, LucideRoute, LucideSettings } from '@lucide/angular';

import { HealthService } from '@core/api';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, LucideBike, LucideRoute, LucideSettings],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shell.html',
})
export class Shell {
  private readonly api = inject(HealthService);
  protected readonly health = rxResource({ stream: () => this.api.getHealth() });
  protected readonly serverState = computed(() => {
    const status = this.health.status();
    return status === 'resolved' ? 'online' : status === 'error' ? 'offline' : 'checking';
  });
}
