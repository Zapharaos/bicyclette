import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';

import { Session } from './session';

/** Sends the JWT with API calls; an expired or revoked one sends the rider back to the login page. */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const session = inject(Session);
  const router = inject(Router);
  const token = session.token();
  const isApi = req.url.startsWith('/api/') || req.url.includes('/api/v1/');

  const authed = token && isApi ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;
  return next(authed).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && err.status === 401 && token && isApi) {
        session.end();
        void router.navigate(['/login'], { queryParams: { error: 'expired' } });
      }
      return throwError(() => err);
    }),
  );
};
