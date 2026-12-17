import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, effect, inject, input, OnDestroy } from '@angular/core';

import * as L from 'leaflet';

import { Point } from './route-data';

const GO = 'oklch(0.84 0.19 132)';
const INK = 'oklch(0.96 0.012 200)';

/** The track on a dark map, with start, finish and the chart's cursor. */
@Component({
  selector: 'app-route-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-80 overflow-hidden rounded-2xl border border-line md:h-[28rem]', role: 'region', 'aria-label': 'Map of the route' },
  template: '',
})
export class RouteMap implements OnDestroy {
  readonly points = input.required<Point[]>();
  readonly cursor = input<number | null>(null);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private map?: L.Map;
  private marker?: L.CircleMarker;
  private resize?: ResizeObserver;

  constructor() {
    afterNextRender(() => {
      const latlngs = this.points().map((p) => L.latLng(p.lat, p.lon));
      this.map = L.map(this.host.nativeElement, { scrollWheelZoom: false });
      // OpenStreetMap's own tiles, darkened in styles.css to sit on the night-road ground.
      // shortcut: OSM's free tile server suits one rider; switch to a hosted tile provider if usage grows.
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(this.map);
      const track = L.polyline(latlngs, { color: GO, weight: 4 }).addTo(this.map);
      L.circleMarker(latlngs[0], { radius: 7, color: INK, fillColor: GO, fillOpacity: 1, weight: 2 }).bindTooltip('Start').addTo(this.map);
      L.circleMarker(latlngs[latlngs.length - 1], { radius: 7, color: GO, fillColor: INK, fillOpacity: 1, weight: 2 })
        .bindTooltip('Finish')
        .addTo(this.map);
      this.map.fitBounds(track.getBounds(), { padding: [24, 24] });
      // Leaflet measures its box once: tell it when the layout changes it (fonts, sidebar, window).
      this.resize = new ResizeObserver(() => this.map?.invalidateSize());
      this.resize.observe(this.host.nativeElement);
    });

    effect(() => {
      const i = this.cursor();
      const p = i === null ? null : this.points()[i];
      if (!this.map) return;
      if (!p) {
        this.marker?.remove();
        this.marker = undefined;
        return;
      }
      this.marker ??= L.circleMarker([p.lat, p.lon], { radius: 8, color: '#000', fillColor: INK, fillOpacity: 1, weight: 2 });
      this.marker.setLatLng([p.lat, p.lon]).addTo(this.map);
    });
  }

  ngOnDestroy(): void {
    this.resize?.disconnect();
    this.map?.remove();
  }
}
