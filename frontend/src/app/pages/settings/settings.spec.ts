import { BASE_PATH } from '@core/api';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';

import { Session } from '@core/auth/session';
import { Settings } from './settings';

describe('Settings', () => {
  function signOut() {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [Settings],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    TestBed.inject(Session).start();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(Settings);
    fixture.detectChanges();
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent?.includes('Sign out'))!.click();
    return { navigate, fixture, http: TestBed.inject(HttpTestingController) };
  }

  it('ends the session on the server, then signs out', () => {
    const { navigate, http } = signOut();
    expect(TestBed.inject(Session).signedIn()).toBe(true);
    http.expectOne('/api/v1/auth/sign-out').flush(null, { status: 204, statusText: 'No Content' });
    expect(TestBed.inject(Session).signedIn()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });

  it('stays signed in, and says so, when the server cannot be reached: only it can remove the cookie', () => {
    const { http, fixture } = signOut();
    http.expectOne('/api/v1/auth/sign-out').error(new ProgressEvent('error'));
    fixture.detectChanges();
    expect(TestBed.inject(Session).signedIn()).toBe(true);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('still signed in');
  });
});

describe('Settings sign-in methods', () => {
  async function render(identities: string[]) {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [Settings],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    TestBed.inject(Session).start();
    const fixture = TestBed.createComponent(Settings);
    TestBed.tick();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/auth/config').flush({ signIn: [{ id: 'oidc', name: 'Tinyauth' }], linkable: ['oidc', 'strava'] });
    http.expectOne('/api/v1/user/me').flush({
      id: 'u1', displayName: 'Ana', avatarUrl: '', email: null, createdAt: '2026-12-17T00:00:00Z',
      identities: identities.map((provider) => ({ provider, linkedAt: '2026-12-17T00:00:00Z' })),
    });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Sign-in'))!.click();
    await fixture.whenStable();
    return { el, http };
  }

  it('offers to link Strava and never to remove the last way in', async () => {
    const { el } = await render(['oidc']);
    expect(el.textContent).toContain('Tinyauth');
    expect(el.querySelector('img[alt="Connect with Strava"]')).not.toBeNull();
    expect([...el.querySelectorAll('button')].some((b) => b.textContent?.includes('Unlink'))).toBe(false);
  });

  it('can unlink one of two linked methods', async () => {
    const { el, http } = await render(['oidc', 'strava']);
    const unlink = [...el.querySelectorAll('button')].filter((b) => b.textContent?.includes('Unlink'));
    expect(unlink.length).toBe(2);
    unlink[1].click();
    expect(http.expectOne('/api/v1/user/identities/strava').request.method).toBe('DELETE');
  });
});

describe('Settings profile', () => {
  it('saves the username, names and picture', async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [Settings],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    TestBed.inject(Session).start();
    const fixture = TestBed.createComponent(Settings);
    TestBed.tick();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/auth/config').flush({ signIn: [], linkable: [] });
    const me = { id: 'u1', displayName: 'Ana', avatarUrl: '', firstName: '', lastName: '', createdAt: '', identities: [], permissions: [] };
    http.expectOne('/api/v1/user/me').flush(me);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const first = el.querySelector<HTMLInputElement>('input[name="firstName"]')!;
    first.value = 'Ana';
    first.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    const req = http.expectOne((r) => r.url === '/api/v1/user/me' && r.method === 'PUT');
    expect(req.request.body).toEqual({ username: '', firstName: 'Ana', lastName: '', avatarUrl: '' });
    req.flush(me);
    TestBed.tick();
    http.expectOne('/api/v1/user/me').flush({ ...me, firstName: 'Ana' });
    await fixture.whenStable();
    expect(el.textContent).toContain('Profile saved.');
  });
});
