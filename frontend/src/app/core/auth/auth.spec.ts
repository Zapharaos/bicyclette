import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';

import { authInterceptor } from './auth.interceptor';
import { Session } from './session';

describe('auth', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()],
    });
  });

  it('drops the JWT an earlier version stored', () => {
    localStorage.setItem('bicyclette.token', 'old-jwt');
    expect(TestBed.inject(Session).signedIn()).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it('signs out and goes to the login page when the API refuses the session', () => {
    const session = TestBed.inject(Session);
    session.start();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    TestBed.inject(HttpClient).get('/api/v1/user/me').subscribe({ error: () => undefined });
    TestBed.inject(HttpTestingController).expectOne('/api/v1/user/me').flush('', { status: 401, statusText: 'Unauthorized' });

    expect(session.signedIn()).toBe(false);
    expect(localStorage.getItem('bicyclette.signed-in')).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { error: 'expired' } });
  });
});
