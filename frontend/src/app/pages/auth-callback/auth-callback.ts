import { ChangeDetectionStrategy, Component, inject, input, OnInit } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';

import { Session } from '@core/auth/session';
import { environment } from '@environments/environment';

/** Lands here from the backend with a one-time ?code=, trades it for the JWT, then opens the app. */
@Component({
  selector: 'app-auth-callback',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './auth-callback.html',
})
export class AuthCallback implements OnInit {
  readonly code = input<string>();

  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly session = inject(Session);

  ngOnInit(): void {
    const code = this.code();
    if (!code) {
      void this.router.navigate(['/login'], { queryParams: { error: 'expired' }, replaceUrl: true });
      return;
    }
    this.http.post<{ token: string }>(`${environment.apiUrl}/api/v1/auth/exchange`, { code }).subscribe({
      next: ({ token }) => {
        this.session.start(token);
        void this.router.navigate(['/ride'], { replaceUrl: true });
      },
      error: () => void this.router.navigate(['/login'], { queryParams: { error: 'expired' }, replaceUrl: true }),
    });
  }
}
