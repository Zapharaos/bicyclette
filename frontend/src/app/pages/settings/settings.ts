import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { LucideBike, LucideBluetooth, LucideChevronRight, LucideGauge, LucideHeartPulse, LucideKeyRound, LucideShieldCheck, LucideUserRound, LucideWeight, LucideZap } from '@lucide/angular';
import { finalize } from 'rxjs';

import { AuthService, UserService } from '@core/api';
import { AuthConfigService } from '@core/auth/auth-config';
import { CurrentUser } from '@core/auth/current-user';
import { Session } from '@core/auth/session';
import { loadProfile, saveProfile } from '../ride/ride-physics';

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
  imports: [DatePipe, FormsModule, RouterLink, LucideBike, LucideBluetooth, LucideChevronRight, LucideGauge, LucideHeartPulse, LucideKeyRound, LucideShieldCheck, LucideUserRound, LucideWeight, LucideZap],
  templateUrl: './settings.html',
})
export class Settings {
  private readonly auth = inject(AuthService);
  private readonly users = inject(UserService);
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly user = inject(CurrentUser).user;
  private readonly config = inject(AuthConfigService).config;
  /** Phones have no Admin entry in the bottom bar: Settings links to it instead. */
  protected readonly isAdmin = computed(() => (this.user.value()?.permissions ?? []).some((p) => p === '*' || p.startsWith('admin.')));

  /** ?linked= and ?link_error= after a link, bound by the router. */
  readonly linked = input<string>();
  readonly link_error = input<string>();

  protected readonly tabs = [
    { id: 'account', label: 'Account' },
    { id: 'rider', label: 'Rider' },
    { id: 'sign-in', label: 'Sign-in' },
  ] as const;
  /** Coming back from linking a provider opens Sign-in, where its result shows. */
  protected readonly tab = linkedSignal<string>(() => (this.linked() || this.link_error() ? 'sign-in' : 'account'));

  /** Weight, FTP and max HR, for the ride's physics and zones. */
  protected readonly profile = signal(loadProfile());
  protected readonly profileFields = [
    { key: 'weightKg', label: 'Your weight', unit: 'kg', min: 30, max: 200 },
    { key: 'bikeKg', label: 'Bike weight', unit: 'kg', min: 3, max: 30 },
    { key: 'ftp', label: 'FTP', unit: 'W', min: 50, max: 600 },
    { key: 'maxHr', label: 'Max heart rate', unit: 'bpm', min: 100, max: 230 },
  ] as const;

  protected readonly viewOptions = [
    { key: 'showPlaces', label: 'Show the street and place you ride through', hint: 'Looked up on OpenStreetMap as you ride, about every 250 m.' },
    { key: 'fullRoad', label: 'Draw the whole route at once', hint: 'Instead of the stretch around you. Heavier on long routes.' },
  ] as const;

  protected toggle(key: 'showPlaces' | 'fullRoad', on: boolean): void {
    this.profile.update((p) => ({ ...p, [key]: on }));
    saveProfile(this.profile());
  }

  protected setProfile(key: 'weightKg' | 'bikeKg' | 'ftp' | 'maxHr', field: HTMLInputElement, min: number, max: number): void {
    const v = field.valueAsNumber;
    if (!(v >= min && v <= max)) {
      field.value = String(this.profile()[key]);
      return;
    }
    this.profile.update((p) => ({ ...p, [key]: v }));
    saveProfile(this.profile());
  }

  /** The profile form, filled from the account once it loads. */
  protected readonly form = linkedSignal(() => {
    const u = this.user.value();
    return { username: u?.username ?? '', firstName: u?.firstName ?? '', lastName: u?.lastName ?? '', avatarUrl: u?.avatarUrl ?? '' };
  });
  protected readonly saving = signal(false);
  protected readonly profileMessage = signal<{ ok: boolean; text: string } | null>(null);

  protected edit(key: 'username' | 'firstName' | 'lastName', value: string): void {
    this.form.update((f) => ({ ...f, [key]: value }));
  }

  /** Shrinks the picked image to 256 px so it can be stored with the account. */
  protected pickPicture(field: HTMLInputElement): void {
    const file = field.files?.[0];
    field.value = '';
    if (!file) return;
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 256 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      this.form.update((f) => ({ ...f, avatarUrl: canvas.toDataURL('image/jpeg', 0.85) }));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      this.profileMessage.set({ ok: false, text: 'That file is not a picture we can read.' });
    };
    img.src = url;
  }

  protected removePicture(): void {
    this.form.update((f) => ({ ...f, avatarUrl: '' }));
  }

  protected saveProfile(): void {
    this.saving.set(true);
    this.profileMessage.set(null);
    this.users
      .updateMe(this.form())
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: () => {
          this.profileMessage.set({ ok: true, text: 'Profile saved.' });
          this.user.reload();
        },
        error: (e: { status?: number }) =>
          this.profileMessage.set({
            ok: false,
            text: e.status === 409 ? 'That username is taken.' : e.status === 400 ? 'Usernames are 3 to 32 letters, digits, dots, dashes or underscores; names up to 100 characters.' : 'Saving failed. Try again in a moment.',
          }),
      });
  }

  protected readonly signingOut = signal(false);
  protected readonly signOutFailed = signal(false);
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
    this.users.link(provider).subscribe({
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
    this.users
      .unlink(provider)
      .pipe(finalize(() => this.busy.set(null)))
      .subscribe({
        next: () => this.user.reload(),
        error: () => this.failure.set('That sign-in method could not be removed. Keep at least one other way to sign in.'),
      });
  }

  /** Revokes the token on the server, then forgets it here, even if the server could not be reached. */
  protected signOut(): void {
    this.signingOut.set(true);
    this.signOutFailed.set(false);
    this.auth
      .signOut()
      .pipe(finalize(() => this.signingOut.set(false)))
      .subscribe({
        next: () => {
          this.session.end();
          void this.router.navigate(['/login']);
        },
        error: () => this.signOutFailed.set(true),
      });
  }
}
