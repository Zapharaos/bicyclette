import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';

import { Session } from './session';

/** An expired or revoked session sends the rider back to the login page. */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const session = inject(Session);
  const router = inject(Router);
  const isApi = req.url.startsWith('/api/') || req.url.includes('/api/v1/');

  return next(req).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && err.status === 401 && session.signedIn() && isApi) {
        session.end();
        void router.navigate(['/login'], { queryParams: { error: 'expired' } });
      }
      return throwError(() => err);
    }),
  );
};
