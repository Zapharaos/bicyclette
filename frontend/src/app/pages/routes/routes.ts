import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { RoutesService } from '@core/api';
import { RouteOutline } from './route-outline';
import { difficulty, explainImport, hoursMinutes, km, metres, percent } from './route-data';

@Component({
  selector: 'app-routes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouteOutline],
  templateUrl: './routes.html',
})
export class RoutesPage {
  private readonly api = inject(RoutesService);

  protected readonly routes = rxResource({ stream: () => this.api.listRoutes() });
  protected readonly query = signal('');
  protected readonly level = signal<'' | 'Easy' | 'Moderate' | 'Hard'>('');
  protected readonly sort = signal<'newest' | 'shortest' | 'longest' | 'flattest' | 'hilliest'>('newest');
  protected readonly levels = ['Easy', 'Moderate', 'Hard'] as const;
  /** The list as searched, filtered by our rating and sorted. */
  protected readonly shown = computed(() => {
    const q = this.query().trim().toLowerCase();
    const by = {
      newest: () => 0,
      shortest: (a: Row, b: Row) => a.distanceM - b.distanceM,
      longest: (a: Row, b: Row) => b.distanceM - a.distanceM,
      flattest: (a: Row, b: Row) => a.elevationGainM - b.elevationGainM,
      hilliest: (a: Row, b: Row) => b.elevationGainM - a.elevationGainM,
    }[this.sort()];
    return (this.routes.value() ?? [])
      .filter((r) => r.name.toLowerCase().includes(q) && (!this.level() || difficulty(r.distanceM, r.elevationGainM) === this.level()))
      .sort(by);
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly km = km;
  protected readonly metres = metres;
  protected readonly percent = percent;
  protected readonly hoursMinutes = hoursMinutes;

  /** Imports the files one after the other, so the first bad one stops the rest and says which it was. */
  protected async import(input: HTMLInputElement): Promise<void> {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    this.busy.set(true);
    this.error.set(null);
    for (const file of files) {
      try {
        await new Promise((resolve, reject) => this.api.importRoute(file).subscribe({ next: resolve, error: reject }));
      } catch (e) {
        this.error.set(`${file.name}: ${explainImport(e)}`);
        break;
      }
    }
    this.busy.set(false);
    this.routes.reload();
  }
}

interface Row { distanceM: number; elevationGainM: number }
