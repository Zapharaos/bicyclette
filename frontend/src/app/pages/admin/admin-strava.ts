import { ChangeDetectionStrategy, Component, effect, inject, output, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { AdminService } from '@core/api';
import { AuthConfigService } from '@core/auth/auth-config';
import { explain } from './admin-api';

/** The Strava API application: replaces auth.strava.client_id, client_secret and redirect_url once saved. */
@Component({
  selector: 'app-admin-strava',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <section class="mt-6 sm:mt-8" aria-labelledby="strava-title">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="strava-title" class="section-title">Strava</h2>
        <!-- Strava's official API logo (brand guidelines 1.2), unmodified. -->
        <img src="strava/powered-by-strava-white.svg" alt="Powered by Strava" width="182" height="18" />
      </div>
      <p class="mt-1 text-ink-muted">
        Your Strava API application, from
        <a class="underline" href="https://www.strava.com/settings/api" target="_blank" rel="noopener">strava.com/settings/api</a>.
        Set its Authorization Callback Domain to this site's host.
      </p>
      @if (app.error()) {
        <p class="mt-4 text-ink-muted">The settings could not be loaded. <button type="button" class="underline" (click)="app.reload()">Retry</button></p>
      } @else if (app.value(); as a) {
        <form class="mt-4 flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4 sm:p-5" (ngSubmit)="save()">
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="flex flex-col gap-1">
              <span class="text-sm">Client ID</span>
              <input name="clientId" inputmode="numeric" autocomplete="off" class="min-h-11 rounded-xl border border-line bg-raised px-4" [ngModel]="clientId()" (ngModelChange)="clientId.set($event)" />
              <span class="text-sm text-ink-muted">Empty turns Strava off.</span>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Client secret</span>
              <input name="clientSecret" type="password" autocomplete="new-password" class="min-h-11 rounded-xl border border-line bg-raised px-4" [placeholder]="a.clientSecretSet ? 'Set. Leave empty to keep it.' : ''" [ngModel]="clientSecret()" (ngModelChange)="clientSecret.set($event)" />
            </label>
            <label class="flex flex-col gap-1 sm:col-span-2">
              <span class="text-sm">Redirect URL</span>
              <input name="redirectUrl" type="url" class="min-h-11 rounded-xl border border-line bg-raised px-4" [ngModel]="redirectUrl()" (ngModelChange)="redirectUrl.set($event)" />
            </label>
          </div>
          @if (message(); as m) {
            <p class="rounded-xl border px-4 py-3" [class]="m.ok ? 'border-go/60 bg-go/10' : 'border-stop/60 bg-stop/10'" [attr.role]="m.ok ? 'status' : 'alert'">{{ m.text }}</p>
          }
          <button type="submit" class="btn-go self-start disabled:opacity-60" [disabled]="saving()">{{ saving() ? 'Saving…' : 'Save' }}</button>
        </form>
      }
    </section>
  `,
})
export class AdminStrava {
  private readonly api = inject(AdminService);
  private readonly authConfig = inject(AuthConfigService).config;
  /** Saved: the sign-in switches depend on whether Strava is available. */
  readonly saved = output();
  protected readonly app = rxResource({ stream: () => this.api.getStravaApp() });
  protected readonly clientId = signal('');
  protected readonly clientSecret = signal('');
  protected readonly redirectUrl = signal('');
  protected readonly saving = signal(false);
  protected readonly message = signal<{ ok: boolean; text: string } | null>(null);

  constructor() {
    effect(() => {
      const a = this.app.value();
      if (a) {
        this.clientId.set(a.clientId);
        this.clientSecret.set('');
        this.redirectUrl.set(a.redirectUrl || `${location.origin}/api/v1/auth/strava/callback`);
      }
    });
  }

  protected save(): void {
    this.saving.set(true);
    this.message.set(null);
    this.api.setStravaApp({ clientId: this.clientId(), clientSecret: this.clientSecret(), redirectUrl: this.redirectUrl() }).subscribe({
      next: (saved) => {
        this.app.set(saved);
        this.authConfig.reload();
        this.saved.emit();
        this.saving.set(false);
        this.message.set({ ok: true, text: saved.clientId ? 'Saved. Riders can connect Strava now.' : 'Saved. Strava is off.' });
      },
      error: (e) => {
        this.saving.set(false);
        this.message.set({ ok: false, text: explain(e) });
      },
    });
  }
}
