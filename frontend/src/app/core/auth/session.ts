import { Injectable, computed, signal } from '@angular/core';

const STORAGE_KEY = 'bicyclette.token';

/** The rider's JWT. Kept in localStorage so a ride never starts with a login screen. */
@Injectable({ providedIn: 'root' })
export class Session {
  private readonly _token = signal<string | null>(localStorage.getItem(STORAGE_KEY));

  readonly token = this._token.asReadonly();
  readonly signedIn = computed(() => this._token() !== null);
  /** The token says the password is a known default (admin/admin): it must be changed first. The server enforces it. */
  readonly mustChangePassword = computed(() => {
    try {
      const payload = this._token()?.split('.')[1];
      return !!payload && JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).pwc === true;
    } catch {
      return false;
    }
  });

  start(token: string): void {
    localStorage.setItem(STORAGE_KEY, token);
    this._token.set(token);
  }

  end(): void {
    localStorage.removeItem(STORAGE_KEY);
    this._token.set(null);
  }
}
