import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, effect, input, OnDestroy, signal, viewChild } from '@angular/core';
import { LucideLocateFixed, LucideMaximize2, LucideMinimize2, LucideMinus, LucidePlus } from '@lucide/angular';

import * as L from 'leaflet';

import { Point } from './route-data';

const GO = 'oklch(0.84 0.19 132)';
const INK = 'oklch(0.96 0.012 200)';
/** On a touch screen one finger scrolls the page, and two move the map; full screen, one finger is enough. */
const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** The track on a dark map, with start, finish and the chart's cursor. Isolated: Leaflet's own z-indexes stay inside. */
@Component({
  selector: 'app-route-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucidePlus, LucideMinus, LucideLocateFixed, LucideMaximize2, LucideMinimize2],
  host: {
    class: 'relative isolate block h-80 overflow-hidden rounded-2xl border border-line md:h-[28rem]',
    role: 'region',
    'aria-label': 'Map of the route',
    '(document:fullscreenchange)': 'onFullscreen()',
  },
  template: `
    <div #box class="relative h-full w-full bg-ground">
      <div #canvas class="absolute inset-0"></div>
      @if (touch && !fullscreen()) {
        <p class="pointer-events-none absolute top-2 left-2 z-[1000] rounded-lg bg-ground/85 px-2 py-1 text-xs text-ink-muted">Two fingers to move the map</p>
      }
      <!-- Light buttons on the dark map, so they stand out from both the tiles and the app. -->
      <div class="absolute top-2 right-2 z-[1000] flex flex-col gap-1.5 sm:top-3 sm:right-3 sm:gap-2">
        <div class="tools">
          <button type="button" aria-label="Zoom in" title="Zoom in" (click)="map?.zoomIn()"><svg lucidePlus class="size-5" aria-hidden="true"></svg></button>
          <button type="button" aria-label="Zoom out" title="Zoom out" (click)="map?.zoomOut()"><svg lucideMinus class="size-5" aria-hidden="true"></svg></button>
        </div>
        <div class="tools">
          <button type="button" aria-label="Show the whole route" title="Show the whole route" (click)="fit()"><svg lucideLocateFixed class="size-5" aria-hidden="true"></svg></button>
        </div>
        @if (canFullscreen) {
          <div class="tools">
            <button type="button" [attr.aria-label]="fullscreen() ? 'Leave full screen' : 'Full screen'" [title]="fullscreen() ? 'Leave full screen' : 'Full screen'" (click)="toggleFullscreen()">
              @if (fullscreen()) { <svg lucideMinimize2 class="size-5" aria-hidden="true"></svg> } @else { <svg lucideMaximize2 class="size-5" aria-hidden="true"></svg> }
            </button>
          </div>
        }
      </div>
    </div>
  `,
  styles: `
    .tools {
      display: flex; flex-direction: column; overflow: hidden; border-radius: 0.875rem;
      background: var(--color-ink); color: var(--color-ground); box-shadow: 0 6px 20px oklch(0 0 0 / 0.45);
    }
    .tools button { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; transition: background 0.15s; }
    .tools button + button { border-top: 1px solid oklch(0 0 0 / 0.12); }
    .tools button:hover { background: var(--color-go); }
    .tools button:active { background: oklch(0.75 0.19 132); }
  `,
})
export class RouteMap implements OnDestroy {
  readonly points = input.required<Point[]>();
  readonly cursor = input<number | null>(null);
  /** Metres ridden: that stretch is drawn bright, the rest of the route dimmed. */
  readonly ridden = input<number | null>(null);

  protected readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  private readonly mapEl = viewChild.required<ElementRef<HTMLElement>>('canvas');
  protected readonly touch = TOUCH;
  protected map?: L.Map;
  private bounds?: L.LatLngBounds;
  protected readonly fullscreen = signal(false);
  protected readonly canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled;
  private marker?: L.CircleMarker;
  private resize?: ResizeObserver;

  constructor() {
    afterNextRender(() => {
      const latlngs = this.points().map((p) => L.latLng(p.lat, p.lon));
      this.map = L.map(this.mapEl().nativeElement, { zoomControl: false, dragging: !TOUCH });
      // OpenStreetMap's own tiles, darkened in styles.css to sit on the night-road ground.
      // shortcut: OSM's free tile server suits one rider; switch to a hosted tile provider if usage grows.
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(this.map);
      const ridden = this.ridden();
      const track = L.polyline(latlngs, ridden === null ? { color: GO, weight: 4 } : { color: INK, opacity: 0.35, weight: 4 }).addTo(this.map);
      if (ridden !== null) {
        const done = this.points().filter((p) => p.dist <= ridden).map((p) => L.latLng(p.lat, p.lon));
        if (done.length > 1) L.polyline(done, { color: GO, weight: 5 }).addTo(this.map);
      }
      L.circleMarker(latlngs[0], { radius: 7, color: INK, fillColor: GO, fillOpacity: 1, weight: 2 }).bindTooltip('Start').addTo(this.map);
      L.circleMarker(latlngs[latlngs.length - 1], { radius: 7, color: GO, fillColor: INK, fillOpacity: 1, weight: 2 })
        .bindTooltip('Finish')
        .addTo(this.map);
      this.bounds = track.getBounds();
      this.fit();
      // Leaflet measures its box once: tell it when the layout changes it (fonts, sidebar, window).
      this.resize = new ResizeObserver(() => this.map?.invalidateSize());
      this.resize.observe(this.mapEl().nativeElement);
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

  protected fit(): void {
    if (this.bounds) this.map?.fitBounds(this.bounds, { padding: [24, 24] });
  }

  protected onFullscreen(): void {
    this.fullscreen.set(document.fullscreenElement === this.box().nativeElement);
    if (TOUCH) this.map?.dragging[this.fullscreen() ? 'enable' : 'disable']();
  }

  protected toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void this.box().nativeElement.requestFullscreen();
  }

  ngOnDestroy(): void {
    this.resize?.disconnect();
    this.map?.remove();
  }
}
