import { BASE_PATH } from '@core/api';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';

import { Session } from '@core/auth/session';
import { AuthCallback } from './auth-callback';

describe('AuthCallback', () => {
  function render(code?: string) {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [AuthCallback],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(AuthCallback);
    if (code) fixture.componentRef.setInput('code', code);
    fixture.detectChanges();
    return { navigate, http: TestBed.inject(HttpTestingController) };
  }

  it('trades the one-time code for a session', () => {
    const { navigate, http } = render('ticket-1');
    const req = http.expectOne('/api/v1/auth/exchange');
    expect(req.request.body).toEqual({ code: 'ticket-1' });
    req.flush(null, { status: 204, statusText: 'No Content' });

    expect(TestBed.inject(Session).signedIn()).toBe(true);
    expect(navigate).toHaveBeenCalledWith(['/ride'], { replaceUrl: true });
  });

  it('sends the rider back to sign in when the code is refused', () => {
    const { navigate, http } = render('used-ticket');
    http.expectOne('/api/v1/auth/exchange').flush('', { status: 401, statusText: 'Unauthorized' });
    expect(TestBed.inject(Session).signedIn()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/login'], { queryParams: { error: 'expired' }, replaceUrl: true });
  });
});
