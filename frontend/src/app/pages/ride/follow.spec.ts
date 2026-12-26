import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { BASE_PATH, RoutesLiveRide } from '@core/api';
import { Follow, followedDistance } from './follow';
import { JoinRide, SCREEN_ID } from './live-ride';

const live: RoutesLiveRide = { screenId: 'pc', rivals: [], routeId: 'r1', routeName: 'Col', trainer: false, canStart: true, distanceM: 1000, elapsedS: 125, climbedM: 12, step: 1, ftpW: 250, maxHrBpm: 190, speedMs: 10, powerW: 210, cadenceRpm: 88, heartRateBpm: 140, gear: 7, running: true, finished: false, ageS: 0.5 };

function setup<T>(component: new () => T) {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }] });
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  return { fixture, http: TestBed.inject(HttpTestingController), el: fixture.nativeElement as HTMLElement };
}

describe('following a ride', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('moves the rider on between updates, but not when paused or without news', () => {
    expect(followedDistance(live, 0.5)).toBe(1010);
    expect(followedDistance(live, 60)).toBe(1050);
    expect(followedDistance({ ...live, running: false }, 2)).toBe(1000);
  });

  it('waits for a ride, then shows it, then says when the road cannot be loaded', async () => {
    const { fixture, http, el } = setup(Follow);
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/rides/live?follow=true').flush(null, { status: 204, statusText: 'No Content' });
    fixture.detectChanges();
    expect(el.textContent).toContain('Nothing to follow yet');

    await vi.advanceTimersByTimeAsync(1000);
    http.expectOne('/api/v1/rides/live?follow=true').flush(live);
    fixture.detectChanges();
    http.expectOne('/api/v1/routes/r1').flush(null, { status: 500, statusText: 'Down' });
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(el.textContent).toContain('36.0');
    expect(el.textContent).toContain('2:05');
    expect(el.textContent).toContain('84 % of FTP'); // of the riding screen's FTP
    expect(el.textContent).toContain('The road could not be loaded');

    el.querySelector<HTMLButtonElement>('[aria-label="Harder gear"]')!.click();
    const sent = http.expectOne('/api/v1/rides/live/commands');
    expect(sent.request.body).toEqual({ action: 'harder' });
    sent.flush(null, { status: 404, statusText: 'Not riding' });
    fixture.detectChanges();
    expect(el.textContent).toContain('did not reach the other device');
  });

  it('shows the ghost and friends on the road and the profile', async () => {
    vi.stubGlobal('ResizeObserver', class { observe = () => undefined; disconnect = () => undefined; }); // jsdom has none
    const { fixture, http, el } = setup(Follow);
    const rival = { ghost: false, moving: false, color: 'red' };
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/rides/live?follow=true').flush({ ...live, running: false, rivals: [{ ...rival, id: 'g', name: "Ann's ghost", distance: 1500, ghost: true }, { ...rival, id: 'b', name: 'Bob', distance: 200 }] });
    fixture.detectChanges();
    const points = [0, 1000, 2000].map((dist) => ({ lat: 45 + dist / 1e5, lon: 6, ele: 100, dist }));
    http.expectOne('/api/v1/routes/r1').flush({ id: 'r1', name: 'Col', distanceM: 2000, preview: [[45, 6], [45.02, 6]], points });
    await vi.advanceTimersByTimeAsync(100);
    fixture.detectChanges();
    expect(el.querySelector('app-road-view')?.textContent).toContain('500 m ahead');
    expect(el.querySelector('app-road-view')?.textContent).toContain('800 m behind');
    const profile = el.querySelector('app-elevation-chart')?.textContent;
    for (const name of ["Ann's ghost", 'Bob', 'You']) expect(profile).toContain(name);
    el.querySelector<HTMLButtonElement>('[aria-label="Show the whole route"]')!.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('app-route-outline circle[fill="red"]')).toHaveLength(2);
  });

  it('starts a ride in preparation', async () => {
    const { fixture, http, el } = setup(Follow);
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/rides/live?follow=true').flush({ ...live, distanceM: 0, elapsedS: 0, speedMs: 0, running: false });
    fixture.detectChanges();
    const buttons = [...el.querySelectorAll('button')];
    expect(buttons.some((b) => b.textContent?.trim() === 'End')).toBe(false);
    buttons.find((b) => b.textContent?.trim() === 'Start')!.click();
    expect(http.expectOne('/api/v1/rides/live/commands').request.body).toEqual({ action: 'resume' });
  });

  it('starts a group ride for its host, and makes the others wait', async () => {
    const { fixture, http, el } = setup(Follow);
    const lobby = { ...live, distanceM: 0, elapsedS: 0, running: false, rivals: [{ id: 'b', name: 'Bob', distance: 0, ghost: false, moving: false, color: 'red' }] };
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/rides/live?follow=true').flush(lobby);
    fixture.detectChanges();
    expect(el.textContent).toContain('Start the group ride');
    await vi.advanceTimersByTimeAsync(500);
    http.expectOne('/api/v1/rides/live?follow=true').flush({ ...lobby, canStart: false });
    fixture.detectChanges();
    expect(el.textContent).toContain('Waiting for the host');
    expect(el.textContent).not.toContain('Start the group ride');
  });

  it('keeps the controls shown after a tap on the road, until the ride pauses or starts', async () => {
    const { fixture, http, el } = setup(Follow);
    const hidden = () => document.documentElement.hasAttribute('data-focus');
    const update = async (l: Partial<RoutesLiveRide>) => {
      await vi.advanceTimersByTimeAsync(500);
      http.expectOne('/api/v1/rides/live?follow=true').flush({ ...live, ...l });
      fixture.detectChanges();
    };
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/rides/live?follow=true').flush(live);
    fixture.detectChanges();
    expect(hidden()).toBe(true);
    el.querySelector<HTMLButtonElement>('[aria-label="Show the controls"]')!.click();
    fixture.detectChanges();
    await update({ distanceM: 1010 });
    expect(hidden()).toBe(false);
    await update({ running: false });
    await update({ running: true });
    expect(hidden()).toBe(true);
  });

  it('offers to join a ride on another screen, not one on this screen or one just left', async () => {
    const { fixture, http, el } = setup(JoinRide);
    const answer = async (l: RoutesLiveRide) => {
      await vi.advanceTimersByTimeAsync(3000);
      http.expectOne('/api/v1/rides/live').flush(l);
      fixture.detectChanges();
      return el.textContent;
    };
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/rides/live').flush(null, { status: 204, statusText: 'No Content' });
    expect(await answer({ ...live, elapsedS: 0, running: false })).toContain('Ready to start');
    expect(await answer(live)).toContain('Riding now');
    expect(await answer({ ...live, screenId: SCREEN_ID })).not.toContain('Join');
    expect(await answer({ ...live, ageS: 9 })).not.toContain('Join');
  });

  it('asks nothing while the tab is hidden or on the riding screen', async () => {
    const { fixture, http } = setup(JoinRide);
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne('/api/v1/rides/live').flush(live);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(9000);
    http.expectNone('/api/v1/rides/live');
    hidden.mockRestore();
    document.dispatchEvent(new Event('visibilitychange'));
    http.expectOne('/api/v1/rides/live').flush(live);
    TestBed.inject(Router).resetConfig([{ path: '**', children: [] }]);
    await TestBed.inject(Router).navigateByUrl('/ride/r1');
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(9000);
    http.expectNone('/api/v1/rides/live');
  });
});

describe('riding with a follower', () => {
  it('shares every 3 s alone, and twice a second once followed', async () => {
    vi.useFakeTimers();
    const { RideSession } = await import('./ride-session');
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }] });
    TestBed.overrideComponent(RideSession, { set: { template: '' } });
    const ride = TestBed.createComponent(RideSession).componentInstance;
    Object.assign(ride, { restored: true, route: { value: () => ({ id: 'r1', name: 'Col', distanceM: 2000, points: [] }) } });
    const http = TestBed.inject(HttpTestingController);
    const shares = async (ms: number, followed: boolean) => {
      let n = 0;
      for (let t = 0; t < ms; t += 100) {
        await vi.advanceTimersByTimeAsync(100);
        for (const r of http.match('/api/v1/rides/live')) {
          n++;
          r.flush({ actions: [], followed });
        }
      }
      return n;
    };
    expect(await shares(9000, false)).toBe(3);
    await shares(3000, true);
    expect(await shares(3000, true)).toBe(6);
    vi.useRealTimers();
  });

  it('does what the other device asks, and ignores what no longer applies', async () => {
    const { RideSession } = await import('./ride-session');
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }] });
    const fixture = TestBed.createComponent(RideSession);
    const ride = fixture.componentInstance as unknown as { obey(a: string, id: string): void; gear(): number; running(): boolean; saving(): boolean };
    ride.obey('harder', 'r1');
    ride.obey('harder', 'r1');
    ride.obey('easier', 'r1');
    expect(ride.gear()).toBe(8);
    ride.obey('pause', 'r1');
    expect(ride.running()).toBe(false);
    ride.obey('resume', 'r1');
    ride.obey('resume', 'r1');
    expect(ride.running()).toBe(true);
    ride.obey('end', 'r1'); // riding: pause first
    expect(ride.saving()).toBe(false);
  });
});
