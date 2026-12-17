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

  it('sends the token with API calls only', () => {
    TestBed.inject(Session).start('jwt-123');
    const http = TestBed.inject(HttpClient);
    const ctl = TestBed.inject(HttpTestingController);

    http.get('/api/v1/user/me').subscribe();
    expect(ctl.expectOne('/api/v1/user/me').request.headers.get('Authorization')).toBe('Bearer jwt-123');

    http.get('https://tiles.example.test/1/2/3.png').subscribe();
    expect(ctl.expectOne('https://tiles.example.test/1/2/3.png').request.headers.has('Authorization')).toBe(false);
  });

  it('signs out and goes to the login page when the API refuses the token', () => {
    const session = TestBed.inject(Session);
    session.start('expired-jwt');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    TestBed.inject(HttpClient).get('/api/v1/user/me').subscribe({ error: () => undefined });
    TestBed.inject(HttpTestingController).expectOne('/api/v1/user/me').flush('', { status: 401, statusText: 'Unauthorized' });

    expect(session.signedIn()).toBe(false);
    expect(localStorage.getItem('bicyclette.token')).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { error: 'expired' } });
  });
});
