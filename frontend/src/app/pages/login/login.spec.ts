import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { provideRouter, Router } from '@angular/router';

import { BASE_PATH } from '@core/api';
import { Session } from '@core/auth/session';
import { Login } from './login';

describe('Login', () => {
  async function render(signIn: { id: string; name: string }[]) {
    TestBed.configureTestingModule({ imports: [Login], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: BASE_PATH, useValue: '' }] });
    const fixture = TestBed.createComponent(Login);
    TestBed.tick();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/auth/config').flush({ signIn, linkable: [] });
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('shows the providers the server enables', async () => {
    const el = await render([{ id: 'oidc', name: 'Tinyauth' }, { id: 'strava', name: 'Strava' }]);
    expect(el.querySelector('a[href="/api/v1/auth/oidc/login"]')?.textContent).toContain('Sign in with Tinyauth');
    expect(el.querySelector('a[href="/api/v1/auth/strava/login"] img')).not.toBeNull();
  });

  it('hides Strava when its sign-in is turned off', async () => {
    const el = await render([{ id: 'oidc', name: 'Tinyauth' }]);
    expect(el.querySelector('a[href="/api/v1/auth/strava/login"]')).toBeNull();
  });
});

describe('Login with a password', () => {
  it('sends the default admin to choose a new password', async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [Login], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: BASE_PATH, useValue: '' }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(Login);
    TestBed.tick();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/auth/config').flush({ signIn: [], linkable: [], password: true });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const [user, pass] = [...el.querySelectorAll<HTMLInputElement>('form input')];
    user.value = 'admin';
    user.dispatchEvent(new Event('input'));
    pass.value = 'admin';
    pass.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('form button[type=submit]')!.click();

    const req = http.expectOne('/api/v1/auth/password/login');
    expect(req.request.body).toEqual({ username: 'admin', password: 'admin' });
    req.flush({ token: 'jwt-1', mustChangePassword: true });
    expect(TestBed.inject(Session).token()).toBe('jwt-1');
    expect(navigate).toHaveBeenCalledWith(['/change-password']);
  });
});

describe('Session', () => {
  it('reads the must-change-password flag from the token', () => {
    localStorage.clear();
    const session = TestBed.inject(Session);
    const token = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/=+$/, '')}.s`;
    session.start(token({ sub: 'u', pwc: true }));
    expect(session.mustChangePassword()).toBe(true);
    session.start(token({ sub: 'u' }));
    expect(session.mustChangePassword()).toBe(false);
  });
});
