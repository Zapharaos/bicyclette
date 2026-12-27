import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { BASE_PATH } from '@core/api';
import { keepPausedRide } from './paused-ride.guard';
import { loadRideInProgress, loadSamples, saveRideInProgress, saveSamples } from './ride-physics';
import { RideSession } from './ride-session';

const paused = { routeId: 'r1', routeName: 'Col', distance: 1200, elapsed: 300, climbed: 10, gear: 7, startedAt: '2026-12-26T10:00:00Z', finished: false, sums: { power: 0, cadence: 0, hr: 0, hrTime: 0, maxPower: 0, maxHr: 0 } };
const samples = [[1, 45, 6, 100, 0, 200, 85, 140, 1]];

describe('a paused ride', () => {
  beforeEach(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal = () => undefined;
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'ride', children: [] }, { path: 'ride/:id', canActivate: [keepPausedRide], children: [] }]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    saveRideInProgress(paused);
    saveSamples(samples);
  });
  afterEach(() => localStorage.clear());

  const open = async (url: string, answer?: 'ok' | 'cancel') => {
    const router = TestBed.inject(Router);
    const done = router.navigateByUrl(url);
    if (answer) {
      const dialog = await vi.waitUntil(() => document.querySelector('dialog'));
      dialog.returnValue = answer;
      dialog.dispatchEvent(new Event('close'));
    }
    await done;
    return router.url;
  };

  it('keeps its samples when a ride screen closes without having started', () => {
    TestBed.overrideComponent(RideSession, { set: { template: '' } });
    TestBed.createComponent(RideSession).destroy();
    expect(loadSamples()).toEqual(samples);
  });

  it('opens its own road without asking', async () => {
    expect(await open('/ride/r1')).toBe('/ride/r1');
    expect(loadSamples()).toEqual(samples);
  });

  it('stays, unless the rider agrees to discard it for another road', async () => {
    expect(await open('/ride/r2', 'cancel')).toBe('/ride');
    expect(loadSamples()).toEqual(samples);
    expect(await open('/ride/r2', 'ok')).toBe('/ride/r2');
    expect(loadRideInProgress()).toBeNull();
    expect(loadSamples()).toEqual([]);
  });

  it('does not start without a trainer', () => {
    TestBed.overrideComponent(RideSession, { set: { template: '' } });
    const ride = TestBed.createComponent(RideSession).componentInstance as unknown as { dev: boolean; start(): string; running(): boolean; toggleRun(): void };
    ride.dev = false; // tests run in development mode, where a slider stands in
    ride.toggleRun();
    expect(ride.running()).toBe(false);
    expect(ride.start()).toBe('follow'); // jsdom has no Bluetooth
  });
});
