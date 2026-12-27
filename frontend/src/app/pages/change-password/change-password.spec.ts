import { BASE_PATH } from '@core/api';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { authInterceptor } from '@core/auth/auth.interceptor';
import { Session } from '@core/auth/session';
import { ChangePassword } from './change-password';

describe('ChangePassword', () => {
  it('stays signed in when the current password is wrong', async () => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [ChangePassword],
      providers: [provideRouter([]), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    const session = TestBed.inject(Session);
    session.start('jwt-1');
    const fixture = TestBed.createComponent(ChangePassword);
    await fixture.whenStable(); // ngModel writes its first values asynchronously
    const el = fixture.nativeElement as HTMLElement;
    const type = (name: string, value: string) => {
      const input = el.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    type('current', 'wrong');
    type('new', 'a-long-enough-password');
    type('confirm', 'a-long-enough-password');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    TestBed.inject(HttpTestingController).expectOne('/api/v1/user/password').flush('invalid-credentials\n', { status: 403, statusText: 'Forbidden' });
    TestBed.tick();

    expect(el.querySelector('[role=alert]')?.textContent).toContain('The current password is wrong.');
    expect(session.signedIn()).toBe(true);
  });
});
