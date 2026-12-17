import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';

import { AuthConfigService } from '@core/auth/auth-config';
import { CurrentUser } from '@core/auth/current-user';
import { Session } from '@core/auth/session';
import { environment } from '@environments/environment';

/** Why linking a provider failed (see auth.Callback). */
const LINK_ERRORS: Record<string, string> = {
  'already-linked': 'That account is already linked to another Bicyclette rider.',
  'provider-taken': 'You already linked another account of this provider. Unlink it first.',
  denied: 'Access was not granted, so nothing was linked.',
  expired: 'Linking took too long. Try again.',
};

@Component({
  selector: 'app-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink],
  templateUrl: './settings.html',
})
export class Settings {
  private readonly http = inject(HttpClient);
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly user = inject(CurrentUser).user;
  private readonly config = inject(AuthConfigService).config;

  /** ?linked= and ?link_error= after a link, bound by the router. */
  readonly linked = input<string>();
  readonly link_error = input<string>();

  protected readonly signingOut = signal(false);
  protected readonly busy = signal<string | null>(null);
  protected readonly failure = signal<string | null>(null);

  protected readonly linkMessage = computed(() => {
    const code = this.link_error();
    return this.failure() ?? (code ? (LINK_ERRORS[code] ?? 'Linking failed. Try again in a moment.') : null);
  });

  /** One row per provider this server can link, with the rider's link if any. */
  protected readonly methods = computed(() => {
    const ids = this.user.value()?.identities ?? [];
    const names: Record<string, string> = { strava: 'Strava' };
    for (const p of this.config.value()?.signIn ?? []) names[p.id] = p.name;
    return (this.config.value()?.linkable ?? []).map((id) => ({
      id,
      name: names[id] ?? 'Single sign-on',
      linkedAt: ids.find((i) => i.provider === id)?.linkedAt ?? null,
    }));
  });
  protected readonly linkedCount = computed(() => this.methods().filter((m) => m.linkedAt).length);

  /** The provider page must be opened by a redirect, so the server answers its URL. */
  protected link(provider: string): void {
    this.busy.set(provider);
    this.failure.set(null);
    this.http.post<{ url: string }>(`${environment.apiUrl}/api/v1/auth/${provider}/link`, null).subscribe({
      next: ({ url }) => window.location.assign(url),
      error: () => {
        this.busy.set(null);
        this.failure.set('The provider could not be reached. Try again in a moment.');
      },
    });
  }

  protected unlink(provider: string): void {
    this.busy.set(provider);
    this.failure.set(null);
    this.http
      .delete(`${environment.apiUrl}/api/v1/user/identities/${provider}`)
      .pipe(finalize(() => this.busy.set(null)))
      .subscribe({
        next: () => this.user.reload(),
        error: () => this.failure.set('That sign-in method could not be removed. Keep at least one other way to sign in.'),
      });
  }

  /** Revokes the token on the server, then forgets it here, even if the server could not be reached. */
  protected signOut(): void {
    this.signingOut.set(true);
    this.http
      .post(`${environment.apiUrl}/api/v1/auth/sign-out`, null)
      .pipe(
        finalize(() => {
          this.session.end();
          void this.router.navigate(['/login']);
        }),
      )
      .subscribe({ error: () => undefined });
  }
}
