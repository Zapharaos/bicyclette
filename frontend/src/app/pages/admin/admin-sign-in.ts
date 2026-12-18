import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { AuthConfigService } from '@core/auth/auth-config';
import { AdminService } from '@core/api';
import { AdminSwitches, Switches, explain } from './admin-api';


@Component({
  selector: 'app-admin-sign-in',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="mt-6 sm:mt-8" [attr.aria-labelledby]="group() + '-switches-title'">
      <h2 [id]="group() + '-switches-title'" class="section-title">{{ group() === 'strava' ? 'Sign in with Strava' : 'Sign-in' }}</h2>
      @if (error()) {
        <p class="mt-4 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">{{ error() }}</p>
      }
      @if (switches.value(); as s) {
        <ul class="mt-4 divide-y divide-line rounded-2xl border border-line bg-surface">
          @for (row of shown(); track row.key) {
            @let locked = s.locked[row.key] || (row.strava && !s.stravaAvailable);
            <li class="flex items-center gap-4 p-4 sm:p-5">
              <label [for]="row.key" class="min-w-0 flex-1">
                <span class="font-semibold">{{ row.label }}</span>
                <span class="block text-sm text-ink-muted">{{ row.strava && !s.stravaAvailable ? 'Save the Strava application above first.' : s.locked[row.key] ? 'Off in the server configuration.' : row.help }}</span>
              </label>
              <input
                type="checkbox"
                role="switch"
                class="switch"
                [id]="row.key"
                [checked]="s[row.key] && !(row.strava && !s.stravaAvailable)"
                [disabled]="locked || saving()"
                (change)="save(s, row.key, $any($event.target).checked)"
              />
            </li>
          }
        </ul>
      } @else if (switches.error()) {
        <p class="mt-4 text-ink-muted">The settings could not be loaded. <button type="button" class="underline" (click)="switches.reload()">Retry</button></p>
      }
    </section>
  `,
})
export class AdminSignIn {
  private readonly api = inject(AdminService);
  private readonly authConfig = inject(AuthConfigService).config;
  protected readonly switches = rxResource({ stream: () => this.api.getSignInSwitches() });
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly rows: { key: keyof Switches; label: string; help: string; strava: boolean }[] = [
    { key: 'registration', label: 'New accounts', help: 'People without an account can create one when they first sign in. Single sign-on has its own switch.', strava: false },
    { key: 'oidcSignUp', label: 'New accounts from single sign-on', help: 'Someone your sign-in provider knows gets an account on first sign-in.', strava: false },
    { key: 'stravaSignIn', label: 'Sign in with Strava', help: 'Shows Connect with Strava on the login page. Riders can still link Strava to upload rides.', strava: true },
    { key: 'stravaSignUp', label: 'New accounts from Strava', help: 'Anyone has a Strava account: leave this off to have accounts come from your own sign-in.', strava: true },
  ];

  /** general: the switches for every provider; strava: the ones that only make sense with the Strava app. */
  readonly group = input<'general' | 'strava'>('general');
  protected readonly shown = computed(() => this.rows.filter((r) => r.strava === (this.group() === 'strava')));

  /** The Strava switches depend on the Strava app (saved above them). */
  reload(): void {
    this.switches.reload();
  }

  protected save(current: AdminSwitches, key: keyof Switches, value: boolean): void {
    const next: Switches = { registration: current.registration, stravaSignIn: current.stravaSignIn, stravaSignUp: current.stravaSignUp, oidcSignUp: current.oidcSignUp, [key]: value };
    this.saving.set(true);
    this.error.set(null);
    this.api.setSignInSwitches(next).subscribe({
      next: (saved) => {
        this.switches.set(saved);
        this.authConfig.reload();
        this.saving.set(false);
      },
      error: (e) => {
        this.error.set(explain(e));
        this.switches.reload(); // put the toggle back to what the server has
        this.saving.set(false);
      },
    });
  }
}
