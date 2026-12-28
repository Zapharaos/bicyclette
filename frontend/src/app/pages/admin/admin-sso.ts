import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { AdminService, AuthSSOSettings } from '@core/api';
import { AuthConfigService } from '@core/auth/auth-config';
import { explain } from './admin-api';

/** The form's copy of the settings: lists are edited as text. */
interface Form {
  enabled: boolean;
  providerName: string;
  iconUrl: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUrl: string;
  scopes: string;
  requireVerifiedEmail: boolean;
  rolesClaim: string;
  allowedRoles: string;
  adminRoles: string;
  roleMapping: string;
}

const list = (text: string, separator: RegExp) =>
  text
    .split(separator)
    .map((v) => v.trim())
    .filter(Boolean);

function toForm(s: AuthSSOSettings): Form {
  return {
    enabled: !!s.enabled,
    providerName: s.providerName ?? '',
    iconUrl: s.iconUrl ?? '',
    issuerUrl: s.issuerUrl ?? '',
    clientId: s.clientId ?? '',
    clientSecret: '',
    redirectUrl: s.redirectUrl ?? `${location.origin}/api/v1/auth/oidc/callback`,
    scopes: (s.scopes ?? []).join(', '),
    requireVerifiedEmail: s.requireVerifiedEmail ?? true,
    rolesClaim: s.rolesClaim ?? '',
    allowedRoles: (s.allowedRoles ?? []).join(', '),
    adminRoles: (s.adminRoles ?? []).join(', '),
    roleMapping: (s.roleMapping ?? []).join('\n'),
  };
}

/** Single sign-on with any OpenID Connect provider, like fihub's: replaces auth.oidc from the configuration once saved. */
@Component({
  selector: 'app-admin-sso',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <section class="mt-6 sm:mt-8" aria-labelledby="sso-title">
      <h2 id="sso-title" class="section-title">Single sign-on</h2>
      <p class="mt-1 text-ink-muted">Any OpenID Connect provider: Authelia, Authentik, Keycloak, Zitadel, tinyauth, Google…</p>
      @if (settings.error()) {
        <p class="mt-4 text-ink-muted">The settings could not be loaded. <button type="button" class="underline" (click)="settings.reload()">Retry</button></p>
      } @else if (form(); as f) {
        <form class="mt-4 flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4 sm:p-5" (ngSubmit)="save(f)">
          <label class="flex items-center gap-3">
            <input type="checkbox" role="switch" class="switch" name="enabled" [(ngModel)]="f.enabled" />
            <span class="font-semibold">Offer single sign-on on the login page</span>
          </label>

          <div class="grid gap-4 sm:grid-cols-2">
            <label class="flex flex-col gap-1">
              <span class="text-sm">Button name</span>
              <input name="providerName" class="min-h-11 rounded-xl border border-line bg-raised px-4" placeholder="single sign-on" [(ngModel)]="f.providerName" />
              <span class="text-sm text-ink-muted">Shows as "Sign in with …".</span>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Button icon</span>
              <input name="iconUrl" type="url" class="min-h-11 rounded-xl border border-line bg-raised px-4" placeholder="https://…/logo.svg" [(ngModel)]="f.iconUrl" />
              <span class="text-sm text-ink-muted">An https:// or data:image/ URL.</span>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Issuer URL</span>
              <input name="issuerUrl" type="url" class="min-h-11 rounded-xl border border-line bg-raised px-4" placeholder="https://auth.example.com" [(ngModel)]="f.issuerUrl" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Redirect URL</span>
              <input name="redirectUrl" type="url" class="min-h-11 rounded-xl border border-line bg-raised px-4" [(ngModel)]="f.redirectUrl" />
              <span class="text-sm text-ink-muted">Register it with the provider too.</span>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Client ID</span>
              <input name="clientId" autocomplete="off" class="min-h-11 rounded-xl border border-line bg-raised px-4" [(ngModel)]="f.clientId" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Client secret</span>
              <input name="clientSecret" type="password" autocomplete="new-password" class="min-h-11 rounded-xl border border-line bg-raised px-4" [placeholder]="secretSet() ? 'Set. Leave empty to keep it.' : ''" [(ngModel)]="f.clientSecret" />
            </label>
            <label class="flex flex-col gap-1 sm:col-span-2">
              <span class="text-sm">Extra scopes</span>
              <input name="scopes" class="min-h-11 rounded-xl border border-line bg-raised px-4" placeholder="groups" [(ngModel)]="f.scopes" />
              <span class="text-sm text-ink-muted">Asked on top of openid, email and profile. Comma-separated. Add offline_access, if your provider allows it, to end the session of someone removed there within 15 minutes. Otherwise it ends after 7 days at most, unless the server sets another limit.</span>
            </label>
          </div>
          <label class="flex items-center gap-3">
            <input type="checkbox" role="switch" class="switch" name="requireVerifiedEmail" [(ngModel)]="f.requireVerifiedEmail" />
            <span>Only trust email addresses the provider marks as verified</span>
          </label>

          <h3 class="mt-2 font-semibold">Roles</h3>
          <div class="grid gap-4 sm:grid-cols-2">
            <label class="flex flex-col gap-1">
              <span class="text-sm">Roles claim</span>
              <input name="rolesClaim" class="min-h-11 rounded-xl border border-line bg-raised px-4" placeholder="groups" [(ngModel)]="f.rolesClaim" />
              <span class="text-sm text-ink-muted">Where the provider lists roles: groups, realm_access.roles…</span>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Allowed roles</span>
              <input name="allowedRoles" class="min-h-11 rounded-xl border border-line bg-raised px-4" [(ngModel)]="f.allowedRoles" />
              <span class="text-sm text-ink-muted">Only these provider roles may sign in. Empty: anyone.</span>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Superadmin roles</span>
              <input name="adminRoles" class="min-h-11 rounded-xl border border-line bg-raised px-4" [(ngModel)]="f.adminRoles" />
              <span class="text-sm text-ink-muted">Provider roles that make someone superadmin, checked at each sign-in.</span>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-sm">Role mapping</span>
              <textarea name="roleMapping" rows="3" class="rounded-xl border border-line bg-raised px-4 py-2" placeholder="cyclists:admin" [(ngModel)]="f.roleMapping"></textarea>
              <span class="text-sm text-ink-muted">One "provider role:Bicyclette role" per line, synchronized at each sign-in.</span>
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
export class AdminSso {
  private readonly api = inject(AdminService);
  private readonly authConfig = inject(AuthConfigService).config;
  protected readonly settings = rxResource({ stream: () => this.api.getSSOSettings() });
  protected readonly form = signal<Form | null>(null);
  protected readonly secretSet = signal(false);
  protected readonly saving = signal(false);
  protected readonly message = signal<{ ok: boolean; text: string } | null>(null);

  constructor() {
    effect(() => {
      const s = this.settings.value();
      if (s) {
        this.form.set(toForm(s));
        this.secretSet.set(s.clientSecretSet);
      }
    });
  }

  protected save(f: Form): void {
    this.saving.set(true);
    this.message.set(null);
    this.api
      .setSSOSettings({
        enabled: f.enabled,
        providerName: f.providerName,
        iconUrl: f.iconUrl,
        issuerUrl: f.issuerUrl,
        clientId: f.clientId,
        clientSecret: f.clientSecret,
        redirectUrl: f.redirectUrl,
        scopes: list(f.scopes, /,/),
        requireVerifiedEmail: f.requireVerifiedEmail,
        rolesClaim: f.rolesClaim,
        allowedRoles: list(f.allowedRoles, /,/),
        adminRoles: list(f.adminRoles, /,/),
        roleMapping: list(f.roleMapping, /\n/),
      })
      .subscribe({
        next: (saved) => {
          this.settings.set(saved);
          this.authConfig.reload();
          this.saving.set(false);
          this.message.set({ ok: true, text: 'Saved. The login page uses these settings now.' });
        },
        error: (e) => {
          this.saving.set(false);
          this.message.set({ ok: false, text: explain(e) });
        },
      });
  }
}
