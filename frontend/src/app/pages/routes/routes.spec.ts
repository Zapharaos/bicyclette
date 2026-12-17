import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { BASE_PATH } from '@core/api';
import { difficulty, gradeAt, gradeBands, hoursMinutes, indexAt, Point } from './route-data';
import { RoutesPage } from './routes';

// 1 km, climbing 50 m over the second half.
const points: Point[] = Array.from({ length: 11 }, (_, i) => ({ lat: 45, lon: 6, dist: i * 100, ele: i <= 5 ? 100 : 100 + (i - 5) * 10 }));

describe('route data', () => {
  it('finds the point at a distance', () => {
    expect(indexAt(points, 0)).toBe(0);
    expect(indexAt(points, 450)).toBe(4);
    expect(indexAt(points, 5000)).toBe(10);
  });

  it('reads the grade and splits the route by it', () => {
    expect(gradeAt(points, 8)).toBeCloseTo(10);
    expect(gradeAt(points, 2)).toBeCloseTo(0);
    const bands = gradeBands(points);
    // The 100 m smoothing window eases into the climb over one segment.
    expect(bands).toEqual([0, 400, 0, 100, 500, 0]);
  });

  it('formats the duration and rates the route', () => {
    expect(hoursMinutes(4 * 3600 + 57 * 60 + 18)).toBe('4:57');
    expect(hoursMinutes(59 * 60 + 40)).toBe('1:00');
    expect(difficulty(81100, 620)).toBe('Hard');
    expect(difficulty(30000, 100)).toBe('Easy');
  });
});

describe('RoutesPage', () => {
  function setup() {
    TestBed.configureTestingModule({
      imports: [RoutesPage],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: BASE_PATH, useValue: '' }],
    });
    const fixture = TestBed.createComponent(RoutesPage);
    fixture.detectChanges();
    return { fixture, http: TestBed.inject(HttpTestingController), el: fixture.nativeElement as HTMLElement };
  }

  it('lists the routes', async () => {
    const { fixture, http, el } = setup();
    http.expectOne('/api/v1/routes').flush([
      { id: 'r1', name: 'Col du Galibier', createdAt: '', distanceM: 34800, elevationGainM: 1245, elevationLossM: 10, minElevationM: 1400, maxElevationM: 2642, maxGrade: 10.1, durationS: 9000, durationEstimated: true, preview: [[48.5, 7.5], [48.2, 7.45]] },
    ]);
    await fixture.whenStable();
    expect(el.textContent).toContain('Col du Galibier');
    expect(el.textContent).toContain('34.8');
    expect(el.querySelector('a[href="/routes/r1"]')).not.toBeNull();
    // The outline: north (start) at the top, the finish below it.
    const [start, end] = [...el.querySelectorAll('app-route-outline circle')].map((c) => Number(c.getAttribute('cy')));
    expect(start).toBeLessThan(end);
  });

  it('uploads a GPX file and says why a bad one was refused', async () => {
    const { fixture, http, el } = setup();
    http.expectOne('/api/v1/routes').flush([]);
    await fixture.whenStable();
    expect(el.textContent).toContain('No routes yet');

    const input = el.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File(['<gpx/>'], 'empty.gpx');
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    const req = http.expectOne((r) => r.method === 'POST' && r.url === '/api/v1/routes');
    expect((req.request.body as FormData).get('file')).toBeInstanceOf(File);
    req.flush('gpx-no-track', { status: 400, statusText: 'Bad Request' });
    await new Promise((resolve) => setTimeout(resolve));
    http.expectOne('/api/v1/routes').flush([]);
    await fixture.whenStable();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('empty.gpx: This GPX file has no track with elevations.');
  });
});
