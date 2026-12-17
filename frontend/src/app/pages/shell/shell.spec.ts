import { BASE_PATH } from '@core/api';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { Shell } from './shell';

describe('Shell', () => {
  function render() {
    TestBed.configureTestingModule({
      imports: [Shell],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    const fixture = TestBed.createComponent(Shell);
    TestBed.tick(); // not whenStable: it would wait on the health request the test answers itself
    return { fixture, http: TestBed.inject(HttpTestingController) };
  }

  it('links to every section', async () => {
    const { fixture } = render();
    const links = [...(fixture.nativeElement as HTMLElement).querySelectorAll('ul a')].map((a) => a.textContent?.trim());
    expect(links).toEqual(['Ride', 'Routes', 'Activities', 'Devices', 'Settings']);
  });

  it('says nothing about the server while it answers', async () => {
    const { fixture, http } = render();
    http.expectOne('/api/v1/health').flush('');
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('[role=status]')).toBeNull();
  });

  it('offers a retry when the server cannot be reached', async () => {
    const { fixture, http } = render();
    http.expectOne('/api/v1/health').error(new ProgressEvent('error'));
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Server offline');
    el.querySelector<HTMLButtonElement>('[role=status] button')!.click();
    TestBed.tick();
    http.expectOne('/api/v1/health');
  });
});
