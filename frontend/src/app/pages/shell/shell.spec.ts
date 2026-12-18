import { BASE_PATH } from '@core/api';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';

import { Pending } from '@pages/friends/pending';

import { Shell } from './shell';

describe('Shell', () => {
  // The real Pending polls every 30 s, which whenStable would wait on.
  const counts = signal({ friendRequests: 0, groupRides: 0 });

  // The health resource reports its answer a task later. Not whenStable: in CI it waits on more than this test owns.
  async function settle() {
    await new Promise((r) => setTimeout(r));
    TestBed.tick();
  }

  function render() {
    TestBed.configureTestingModule({
      imports: [Shell],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }, { provide: Pending, useValue: { counts: { value: counts } } }],
    });
    const fixture = TestBed.createComponent(Shell);
    TestBed.tick(); // not whenStable: it would wait on the health request the test answers itself
    return { fixture, http: TestBed.inject(HttpTestingController) };
  }

  it('links to every section', () => {
    const { fixture } = render();
    const links = [...(fixture.nativeElement as HTMLElement).querySelectorAll('ul a')].map((a) => a.textContent?.trim());
    expect(links).toEqual(['Ride', 'Routes', 'Activities', 'Friends', 'Devices', 'Settings']);
  });

  it('counts what waits for an answer on Friends', () => {
    counts.set({ friendRequests: 2, groupRides: 1 });
    const { fixture } = render();
    expect((fixture.nativeElement as HTMLElement).querySelector('a[href="/friends"]')?.textContent).toContain('3 waiting for you');
    counts.set({ friendRequests: 0, groupRides: 0 });
  });

  it('says nothing about the server while it answers', async () => {
    const { fixture, http } = render();
    http.expectOne('/api/v1/health').flush('');
    await settle();
    expect((fixture.nativeElement as HTMLElement).querySelector('[role=status]')).toBeNull();
  });

  it('offers a retry when the server cannot be reached', async () => {
    const { fixture, http } = render();
    http.expectOne('/api/v1/health').error(new ProgressEvent('error'));
    await settle();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Server offline');
    el.querySelector<HTMLButtonElement>('[role=status] button')!.click();
    TestBed.tick();
    http.expectOne('/api/v1/health');
  });
});
