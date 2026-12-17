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
    TestBed.inject(Session).start('jwt-1');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(Settings);
    fixture.detectChanges();
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent?.includes('Sign out'))!.click();
    return { navigate, http: TestBed.inject(HttpTestingController) };
  }

  it('revokes the token on the server, then signs out', () => {
    const { navigate, http } = signOut();
    expect(TestBed.inject(Session).signedIn()).toBe(true);
    http.expectOne('/api/v1/auth/sign-out').flush(null, { status: 204, statusText: 'No Content' });
    expect(TestBed.inject(Session).signedIn()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });

  it('still signs out here when the server cannot be reached', () => {
    const { http } = signOut();
    http.expectOne('/api/v1/auth/sign-out').error(new ProgressEvent('error'));
    expect(TestBed.inject(Session).signedIn()).toBe(false);
  });
});
