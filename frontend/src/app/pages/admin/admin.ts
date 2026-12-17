import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { CurrentUser } from '@core/auth/current-user';
import { can } from '@core/auth/permissions';
import { AdminRiders } from './admin-riders';
import { AdminRoles } from './admin-roles';
import { AdminSignIn } from './admin-sign-in';
import { AdminSso } from './admin-sso';
import { AdminStrava } from './admin-strava';

/** The admin panel: each section shows when the rider's roles allow it (the server checks again). */
@Component({
  selector: 'app-admin',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AdminRiders, AdminRoles, AdminSignIn, AdminSso, AdminStrava],
  template: `
    <main class="page">
      <h1 class="page-title">Admin</h1>
      <p class="page-lede">Who can sign in to this Bicyclette, and what each rider may change.</p>
      @if (user.isLoading()) {
        <p class="mt-10 text-ink-muted">Loading…</p>
      } @else {
        @if (allows('admin.settings.update')) {
          <app-admin-sign-in #signIn />
          <app-admin-strava (saved)="signIn.reload()" />
          <app-admin-sso />
        }
        @if (allows('admin.users.list')) {
          <app-admin-riders [canEdit]="allows('admin.users.roles.update')" [isSuperadmin]="allows('*')" />
        }
        @if (allows('admin.roles.list')) {
          <app-admin-roles [canEdit]="allows('admin.roles.update')" />
        }
        @if (!anything()) {
          <p class="empty text-ink-muted">Your roles give you no admin rights.</p>
        }
      }
    </main>
  `,
})
export class Admin {
  protected readonly user = inject(CurrentUser).user;
  private readonly permissions = computed(() => this.user.value()?.permissions);
  protected readonly anything = computed(() =>
    ['admin.settings.update', 'admin.users.list', 'admin.roles.list'].some((p) => this.allows(p)),
  );

  protected allows(permission: string): boolean {
    return can(this.permissions(), permission);
  }
}
