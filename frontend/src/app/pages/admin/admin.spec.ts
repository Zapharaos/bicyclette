import { BASE_PATH } from '@core/api';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { Session } from '@core/auth/session';
import { Shell } from '@pages/shell/shell';
import { Admin } from './admin';

const SWITCHES = {
  registration: true, stravaSignIn: true, stravaSignUp: false, oidcSignUp: true,
  locked: { registration: false, stravaSignIn: false, stravaSignUp: true, oidcSignUp: false }, stravaAvailable: true,
};
const ROLES = [
  { id: 'r1', name: 'superadmin', permissions: ['*'] },
  { id: 'r2', name: 'admin', permissions: ['admin.users.list'] },
];

/** Lets answered requests reach the view. Not whenStable: it would wait on the requests a test leaves open. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve));
  TestBed.tick();
}

describe('Admin', () => {
  async function render(permissions: string[]) {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [Admin],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    TestBed.inject(Session).start('jwt-1');
    const fixture = TestBed.createComponent(Admin);
    TestBed.tick();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/v1/user/me').flush({ id: 'me', displayName: 'Ana', avatarUrl: '', email: null, createdAt: '', identities: [], permissions });
    await settle();
    return { el: fixture.nativeElement as HTMLElement, http };
  }

  it('shows only the tabs the roles allow', async () => {
    const { el, http } = await render(['admin.users.list']);
    http.expectOne('/api/v1/admin/users');
    http.expectOne('/api/v1/admin/roles');
    http.expectNone('/api/v1/admin/settings/sign-in');
    expect(el.textContent).toContain('Riders');
    expect(el.textContent).not.toContain('Sign-in');
  });

  it('keeps the single sign-on settings for superadmins', async () => {
    const { el } = await render(['admin.settings.update']);
    expect(el.textContent).toContain('Sign-in');
    expect(el.textContent).not.toContain('Single sign-on');
  });

  it('keeps the Strava application for superadmins, not its switches', async () => {
    const { el, http } = await render(['admin.settings.update']);
    http.expectOne('/api/v1/admin/settings/sign-in').flush(SWITCHES);
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Strava')!.click();
    await settle();
    http.expectOne('/api/v1/admin/settings/sign-in').flush(SWITCHES);
    await settle();
    http.expectNone('/api/v1/admin/settings/strava');
    expect(el.querySelector('#stravaSignIn')).not.toBeNull();
  });

  it('says when the roles give no rights', async () => {
    const { el } = await render([]);
    expect(el.textContent).toContain('Your roles give you no admin rights.');
  });

  it('turns Strava sign-in off, and keeps a config-locked switch disabled', async () => {
    const { el, http } = await render(['*']);
    http.expectOne('/api/v1/admin/settings/sign-in').flush(SWITCHES);
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Strava')!.click();
    await settle();
    http.expectOne('/api/v1/admin/settings/sign-in').flush(SWITCHES);
    await settle();

    expect(el.querySelector<HTMLInputElement>('#stravaSignUp')!.disabled).toBe(true);
    expect(el.textContent).toContain('Off in the server configuration.');

    const stravaSignIn = el.querySelector<HTMLInputElement>('#stravaSignIn')!;
    stravaSignIn.click();
    const put = http.expectOne('/api/v1/admin/settings/sign-in');
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({ registration: true, stravaSignIn: false, stravaSignUp: false, oidcSignUp: true });
  });

  it('offers only what your own rights cover, and blocks a rider once confirmed', async () => {
    const { el, http } = await render(['admin.users.list', 'admin.users.roles.update', 'admin.users.block']);
    const rider = { email: null, createdAt: '2026-12-17T00:00:00Z', providers: ['oidc'], blocked: false };
    http.expectOne('/api/v1/admin/users').flush([
      { ...rider, id: 'me', displayName: 'Ana', roles: ['admin'] },
      { ...rider, id: 'b', displayName: 'Bob', roles: ['admin'] },
      { ...rider, id: 'c', displayName: 'Cid', roles: ['superadmin'] },
    ]);
    http.match('/api/v1/admin/roles').forEach((r) => r.flush(ROLES));
    await settle();

    const roles = [...el.querySelectorAll<HTMLInputElement>('[aria-label="Roles of Bob"] input')];
    expect(roles.map((i) => i.disabled)).toEqual([true, false]);
    const block = [...el.querySelectorAll<HTMLButtonElement>('button[aria-label^="Block "]')];
    expect(block.map((b) => b.getAttribute('aria-label'))).toEqual(['Block Bob']);

    // jsdom has no showModal: answer the question with its confirm button.
    HTMLDialogElement.prototype.showModal = function () {
      queueMicrotask(() => {
        this.returnValue = 'ok';
        this.dispatchEvent(new Event('close'));
      });
    };
    block[0].click();
    await settle();
    const put = http.expectOne('/api/v1/admin/users/b/blocked');
    expect(put.request.body).toEqual({ blocked: true });
  });

  it('explains why the last superadmin cannot step down', async () => {
    const { el, http } = await render(['*']);
    [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Riders'))!.click();
    await settle();
    http.expectOne('/api/v1/admin/users').flush([
      { id: 'me', displayName: 'Ana', email: null, createdAt: '2026-12-17T00:00:00Z', providers: ['oidc'], roles: ['superadmin'] },
    ]);
    http.match('/api/v1/admin/roles').forEach((r) => r.flush(ROLES));
    await settle();

    el.querySelector<HTMLInputElement>('[aria-label="Roles of Ana"] input')!.click();
    http.expectOne('/api/v1/admin/users/me/roles').flush('last-superadmin\n', { status: 409, statusText: 'Conflict' });
    await settle();
    expect(el.textContent).toContain('Someone must stay superadmin');
  });
});

describe('Shell admin link', () => {
  it('shows Admin to riders with admin rights only', async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [Shell], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }] });
    TestBed.inject(Session).start('jwt-1');
    const fixture = TestBed.createComponent(Shell);
    TestBed.tick();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/user/me')
      .flush({ id: 'me', displayName: 'Ana', avatarUrl: '', email: null, createdAt: '', identities: [], permissions: ['admin.users.list'] });
    await settle();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Admin');
  });
});
