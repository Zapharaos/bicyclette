import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { provideRouter, Router } from '@angular/router';

import { BASE_PATH } from '@core/api';
import { Session } from '@core/auth/session';
import { Login } from './login';

describe('Login with a password', () => {
  it('signs in and opens the app', async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [Login], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: BASE_PATH, useValue: '' }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(Login);
    TestBed.tick();
    const http = TestBed.inject(HttpTestingController);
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
    req.flush({ token: 'jwt-1' });
    expect(TestBed.inject(Session).token()).toBe('jwt-1');
    expect(navigate).toHaveBeenCalledWith(['/ride']);
  });
});
