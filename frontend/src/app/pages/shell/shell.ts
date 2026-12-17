import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LucideBike, LucideRoute, LucideSettings } from '@lucide/angular';

import { environment } from '@environments/environment';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, LucideBike, LucideRoute, LucideSettings],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shell.html',
})
export class Shell {
  protected readonly health = httpResource.text(() => `${environment.apiUrl}/api/v1/health`);
  protected readonly serverState = computed(() => {
    const status = this.health.status();
    return status === 'resolved' ? 'online' : status === 'error' ? 'offline' : 'checking';
  });
}
