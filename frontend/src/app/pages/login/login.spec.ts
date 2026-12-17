import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { Login } from './login';

describe('Login', () => {
  async function render(signIn: { id: string; name: string }[]) {
    TestBed.configureTestingModule({ imports: [Login], providers: [provideHttpClient(), provideHttpClientTesting()] });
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
