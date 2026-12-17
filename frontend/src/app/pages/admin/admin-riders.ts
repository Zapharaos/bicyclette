import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { rxResource } from '@angular/core/rxjs-interop';

import { CurrentUser } from '@core/auth/current-user';
import { AdminService } from '@core/api';
import { Rider, SUPERADMIN, explain } from './admin-api';


@Component({
  selector: 'app-admin-riders',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe],
  template: `
    <section class="mt-6 sm:mt-8" aria-labelledby="riders-title">
      <h2 id="riders-title" class="section-title">Riders</h2>
      @if (error()) {
        <p class="mt-4 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">{{ error() }}</p>
      }
      @if (riders.value(); as list) {
        <ul class="mt-4 divide-y divide-line rounded-2xl border border-line bg-surface">
          @for (rider of list; track rider.id) {
            <li class="flex flex-wrap items-start gap-x-6 gap-y-3 p-4 sm:p-5">
              <div class="min-w-48 flex-1">
                <p class="font-semibold">{{ rider.displayName }}</p>
                <p class="text-sm text-ink-muted">
                  {{ rider.email ?? 'No email' }} · {{ rider.providers.join(', ') || 'no sign-in' }} · joined {{ rider.createdAt | date: 'mediumDate' }}
                </p>
              </div>
              <fieldset class="flex flex-wrap gap-2" [attr.aria-label]="'Roles of ' + rider.displayName">
                @for (role of roles.value() ?? []; track role.id) {
                  <label
                    class="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-line px-4 font-medium text-ink-muted transition-colors hover:border-ink-muted has-checked:border-go has-checked:bg-go has-checked:text-go-ink has-disabled:cursor-not-allowed has-disabled:opacity-50 has-focus-visible:outline-2 has-focus-visible:outline-offset-3 has-focus-visible:outline-go"
                  >
                    <input
                      type="checkbox"
                      class="sr-only"
                      [checked]="rider.roles.includes(role.name)"
                      [disabled]="!canEdit() || busy() === rider.id || (role.name === superadmin && !isSuperadmin())"
                      (change)="toggle(rider, role.name, $any($event.target).checked)"
                    />
                    {{ role.name }}
                  </label>
                }
              </fieldset>
            </li>
          }
        </ul>
      } @else if (riders.error()) {
        <p class="mt-4 text-ink-muted">The riders could not be loaded. <button type="button" class="underline" (click)="riders.reload()">Retry</button></p>
      }
    </section>
  `,
})
export class AdminRiders {
  private readonly api = inject(AdminService);
  private readonly me = inject(CurrentUser).user;
  readonly canEdit = input(false);
  readonly isSuperadmin = input(false);

  protected readonly superadmin = SUPERADMIN;
  protected readonly riders = rxResource({ stream: () => this.api.listRiders() });
  protected readonly roles = rxResource({ stream: () => this.api.listRoles() });
  protected readonly busy = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected toggle(rider: Rider, role: string, on: boolean): void {
    const roles = on ? [...rider.roles, role] : rider.roles.filter((r) => r !== role);
    this.busy.set(rider.id);
    this.error.set(null);
    this.api.updateRiderRoles(rider.id, { roles }).subscribe({
      next: () => {
        this.busy.set(null);
        this.riders.reload();
        if (rider.id === this.me.value()?.id) this.me.reload(); // own rights changed
      },
      error: (e) => {
        this.busy.set(null);
        this.error.set(explain(e));
        this.riders.reload();
      },
    });
  }
}
