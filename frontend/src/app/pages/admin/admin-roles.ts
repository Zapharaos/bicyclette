import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { Observable } from 'rxjs';

import { AdminService } from '@core/api';
import { CurrentUser } from '@core/auth/current-user';
import { can } from '@core/auth/permissions';
import { ask } from '@core/ui/confirm';
import { Permission, Role, SUPERADMIN, explain } from './admin-api';


@Component({
  selector: 'app-admin-roles',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="mt-6 sm:mt-8" aria-labelledby="roles-title">
      <h2 id="roles-title" class="section-title">Roles</h2>
      <p class="mt-1 text-ink-muted">Superadmin can do everything and cannot be changed.</p>
      @if (error()) {
        <p class="mt-4 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">{{ error() }}</p>
      }

      @for (role of roles.value() ?? []; track role.id) {
        <article class="mt-4 rounded-2xl border border-line bg-surface p-4 sm:p-5" [attr.aria-label]="'Role ' + role.name">
          <div class="flex items-center gap-4">
            <h3 class="flex-1 text-lg font-semibold">{{ role.name }}</h3>
            @if (canEdit() && role.name !== superadmin && holds(role.permissions)) {
              <button type="button" class="btn-quiet disabled:opacity-60" [disabled]="busy()" (click)="remove(role)">Delete</button>
            }
          </div>
          @if (role.name !== superadmin) {
            <ul class="mt-3 grid gap-x-6 sm:grid-cols-2">
              @for (permission of grantable(); track permission.id) {
                <li>
                  <label class="flex min-h-11 items-center gap-3">
                    <input
                      type="checkbox"
                      class="size-5 accent-go disabled:opacity-50"
                      [checked]="role.permissions.includes(permission.value)"
                      [disabled]="!canEdit() || busy() || !holds([permission.value, ...role.permissions])"
                      (change)="toggle(role, permission.value, $any($event.target).checked)"
                    />
                    <span>{{ permission.description }}</span>
                  </label>
                </li>
              }
            </ul>
          }
        </article>
      }

      @if (canEdit()) {
        <form class="mt-4 flex flex-wrap items-end gap-3" (submit)="$event.preventDefault(); create(name.value); name.value = ''">
          <label class="flex flex-col gap-1">
            <span class="text-sm text-ink-muted">New role</span>
            <input #name required maxlength="100" class="min-h-11 rounded-xl border border-line bg-raised px-4" placeholder="coach" />
          </label>
          <button type="submit" class="btn-go disabled:opacity-60" [disabled]="busy()">Add role</button>
        </form>
      }
    </section>
  `,
})
export class AdminRoles {
  private readonly api = inject(AdminService);
  private readonly me = inject(CurrentUser).user;
  readonly canEdit = input(false);

  protected readonly superadmin = SUPERADMIN;
  protected readonly roles = rxResource({ stream: () => this.api.listRoles() });
  private readonly permissions = rxResource({ stream: () => this.api.listPermissions() });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** "*" belongs to superadmin alone. */
  protected grantable(): Permission[] {
    return (this.permissions.value() ?? []).filter((p) => p.value !== '*');
  }

  /** The server refuses changing rights you do not have yourself. */
  protected holds(permissions: string[]): boolean {
    return permissions.every((p) => can(this.me.value()?.permissions, p));
  }

  protected toggle(role: Role, permission: string, on: boolean): void {
    const permissions = on ? [...role.permissions, permission] : role.permissions.filter((p) => p !== permission);
    this.run(this.api.updateRole(role.id, { name: role.name, permissions }));
  }

  protected create(name: string): void {
    if (name.trim()) this.run(this.api.createRole({ name: name.trim(), permissions: [] }));
  }

  protected async remove(role: Role): Promise<void> {
    if (await ask(`Delete the role "${role.name}"? Riders who have it lose its rights.`, 'Delete', 'Cancel', true)) {
      this.run(this.api.removeRole(role.id));
    }
  }

  private run(request: Observable<unknown>): void {
    this.busy.set(true);
    this.error.set(null);
    request.subscribe({
      next: () => {
        this.busy.set(false);
        this.roles.reload();
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(explain(e));
        this.roles.reload();
      },
    });
  }
}
