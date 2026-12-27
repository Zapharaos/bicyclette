import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';

import { ask } from '@core/ui/confirm';
import { km } from '../routes/route-data';
import { loadRideInProgress, saveRideInProgress } from './ride-physics';

/** Only one unsaved ride is kept: opening another road asks before it takes the place of the paused one. */
export const keepPausedRide: CanActivateFn = async (route) => {
  const router = inject(Router);
  const saved = loadRideInProgress();
  if (!saved || saved.elapsed < 1 || saved.routeId === route.paramMap.get('id')) return true;
  if (!(await ask(`You have an unsaved ride on ${saved.routeName}, ${km(saved.distance)} km in. Opening another route discards it.`, 'Discard it', 'Keep it', true))) return router.parseUrl('/ride');
  saveRideInProgress(null);
  return true;
};
