import { Injectable, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { switchMap, timer } from 'rxjs';

import { FriendsService } from '@core/api';

/** What waits for the rider's answer, for the nav badge; refreshed every 30 s. */
@Injectable({ providedIn: 'root' })
export class Pending {
  private readonly api = inject(FriendsService);
  readonly counts = rxResource({ stream: () => timer(0, 30_000).pipe(switchMap(() => this.api.getPending())) });
}
