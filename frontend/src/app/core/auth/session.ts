import { Injectable, signal } from '@angular/core';

const STORAGE_KEY = 'bicyclette.signed-in';

/**
 * Whether the rider is signed in on this device. The session itself is a cookie that scripts cannot read;
 * this only tells which pages to show, without waiting for the server.
 */
@Injectable({ providedIn: 'root' })
export class Session {
  private readonly _signedIn = signal(localStorage.getItem(STORAGE_KEY) !== null);

  readonly signedIn = this._signedIn.asReadonly();

  constructor() {
    localStorage.removeItem('bicyclette.token'); // earlier versions kept the JWT here
  }

  start(): void {
    localStorage.setItem(STORAGE_KEY, '1');
    this._signedIn.set(true);
  }

  end(): void {
    localStorage.removeItem(STORAGE_KEY);
    this._signedIn.set(false);
  }
}
