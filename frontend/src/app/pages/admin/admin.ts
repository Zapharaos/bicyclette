import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideArrowLeft, LucideLogIn, LucideShield, LucideShieldCheck, LucideUsers } from '@lucide/angular';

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
  imports: [AdminRiders, AdminRoles, AdminSignIn, AdminSso, AdminStrava, RouterLink, LucideArrowLeft, LucideLogIn, LucideShield, LucideShieldCheck, LucideUsers],
  template: `
    <main class="page">
      <a routerLink="/settings" class="-mt-2 mb-2 inline-flex min-h-11 items-center gap-2 text-ink-muted hover:text-ink md:hidden">
        <svg lucideArrowLeft class="size-5" aria-hidden="true"></svg> Settings
      </a>
      <h1 class="page-title">Admin</h1>
      <p class="page-lede">Who can sign in to this Bicyclette, and what each rider may change.</p>
      @if (user.isLoading()) {
        <p class="mt-10 text-ink-muted">Loading…</p>
      } @else if (tabs().length) {
        <div class="tabs mt-6 w-fit sm:mt-8" role="group" aria-label="Admin section">
          @for (t of tabs(); track t.id) {
            <button type="button" class="tab" [attr.aria-pressed]="tab() === t.id" (click)="tab.set(t.id)">
              @switch (t.id) {
                @case ('sign-in') { <svg lucideLogIn class="size-5" aria-hidden="true"></svg> }
                @case ('strava') { <img src="strava/strava.svg" alt="" class="size-5" /> }
                @case ('sso') { <svg lucideShieldCheck class="size-5" aria-hidden="true"></svg> }
                @case ('riders') { <svg lucideUsers class="size-5" aria-hidden="true"></svg> }
                @case ('roles') { <svg lucideShield class="size-5" aria-hidden="true"></svg> }
              }
              <span class="tab-label">{{ t.label }}</span>
            </button>
          }
        </div>
        @switch (tab()) {
          @case ('sign-in') {
            <app-admin-sign-in />
          }
          @case ('strava') {
            @if (allows('*')) {
              <app-admin-strava (saved)="stravaSwitches.reload()" />
            }
            <app-admin-sign-in group="strava" #stravaSwitches />
          }
          @case ('sso') {
            <app-admin-sso />
          }
          @case ('riders') {
            <app-admin-riders [canEdit]="allows('admin.users.roles.update')" [canBlock]="allows('admin.users.block')" />
          }
          @case ('roles') {
            <app-admin-roles [canEdit]="allows('admin.roles.update')" />
          }
        }
      } @else {
        <p class="empty text-ink-muted">Your roles give you no admin rights.</p>
      }
    </main>
  `,
})
export class Admin {
  protected readonly user = inject(CurrentUser).user;
  private readonly permissions = computed(() => this.user.value()?.permissions);
  /** One tab per section the roles allow, the first one open. */
  protected readonly tabs = computed(() =>
    [
      { id: 'sign-in', label: 'Sign-in', permission: 'admin.settings.update' },
      { id: 'strava', label: 'Strava', permission: 'admin.settings.update' },
      { id: 'sso', label: 'Single sign-on', permission: '*' },
      { id: 'riders', label: 'Riders', permission: 'admin.users.list' },
      { id: 'roles', label: 'Roles', permission: 'admin.roles.list' },
    ].filter((t) => this.allows(t.permission)),
  );
  protected readonly tab = linkedSignal(() => this.tabs()[0]?.id);

  protected allows(permission: string): boolean {
    return can(this.permissions(), permission);
  }
}
