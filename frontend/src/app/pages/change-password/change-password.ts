import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { UserService } from '@core/api';

const MIN_LENGTH = 10;

/** Choose a new password (from Settings). */
@Component({
  selector: 'app-change-password',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <main class="grid min-h-dvh place-items-center px-5 py-12">
      <form class="flex w-full max-w-sm flex-col gap-4" (ngSubmit)="save()">
        <h1 class="font-display text-4xl font-semibold uppercase">Choose a password</h1>
        @if (error(); as text) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">{{ text }}</p>
        }
        <label class="flex flex-col gap-1">
          <span class="text-sm">Current password</span>
          <input name="current" type="password" required autocomplete="current-password" class="min-h-11 rounded-xl border border-line bg-raised px-4" [ngModel]="current()" (ngModelChange)="current.set($event)" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-sm">New password</span>
          <input name="new" type="password" required [minlength]="min" autocomplete="new-password" aria-describedby="new-help" class="min-h-11 rounded-xl border border-line bg-raised px-4" [ngModel]="next()" (ngModelChange)="next.set($event)" />
          <span id="new-help" class="text-sm text-ink-muted">At least {{ min }} characters. Your other devices will be signed out.</span>
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-sm">New password again</span>
          <input name="confirm" type="password" required autocomplete="new-password" class="min-h-11 rounded-xl border border-line bg-raised px-4" [ngModel]="confirm()" (ngModelChange)="confirm.set($event)" />
        </label>
        <div class="flex flex-wrap gap-3">
          <button type="submit" class="btn-go disabled:opacity-60" [disabled]="saving()">{{ saving() ? 'Saving…' : 'Save password' }}</button>
          <button type="button" class="btn-quiet" (click)="leave()">Cancel</button>
        </div>
      </form>
    </main>
  `,
})
export class ChangePassword {
  private readonly users = inject(UserService);
  private readonly router = inject(Router);

  protected readonly min = MIN_LENGTH;
  protected readonly current = signal('');
  protected readonly next = signal('');
  protected readonly confirm = signal('');
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected save(): void {
    if (this.next().length < MIN_LENGTH) return this.error.set(`The new password needs at least ${MIN_LENGTH} characters.`);
    if (this.next() !== this.confirm()) return this.error.set('The two new passwords differ.');
    if (this.next() === this.current()) return this.error.set('Choose a password different from the current one.');
    this.saving.set(true);
    this.error.set(null);
    this.users.changePassword({ current: this.current(), new: this.next() }).subscribe({
      next: () => this.leave(),
      error: (e: { status?: number }) => {
        this.saving.set(false);
        this.error.set(e.status === 403 ? 'The current password is wrong.' : e.status === 400 ? `Use at least ${MIN_LENGTH} characters, different from the current password.` : 'Saving failed. Try again in a moment.');
      },
    });
  }

  protected leave(): void {
    void this.router.navigate(['/settings']);
  }
}
