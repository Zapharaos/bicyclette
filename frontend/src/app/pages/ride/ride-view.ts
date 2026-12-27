import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { LucideLayers, LucideMap, LucidePause, LucidePlay } from '@lucide/angular';

import { RoutesRoute } from '@core/api';
import { gradeAt, indexAt } from '../routes/route-data';
import { RouteOutline } from '../routes/route-outline';
import { hudOf, LiveNumbers, LivePanel } from './live-panel';
import { Rival } from './rivals';
import { positionAt, RoadView } from './road-view';

/** The ride right now; what depends on the road is worked out here. */
export type RideNumbers = Omit<LiveNumbers, 'total' | 'grade'>;

const MAP_KEY = 'ride-map';

/**
 * A ride on screen, the same whether it is ridden here or followed from another device: the page around it says where the
 * numbers come from and does what the buttons ask. Slots: header, notice (under the progress bar), road (over the road);
 * the rest goes below.
 */
@Component({
  selector: 'app-ride-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RoadView, RouteOutline, LivePanel, LucideLayers, LucideMap, LucidePause, LucidePlay],
  template: `
    @let n = numbers();
    <main class="mx-auto flex max-w-6xl flex-col gap-3 p-3 md:p-5 short:gap-2 short:p-2">
      <!-- The first screen: on a phone the road takes what the rest leaves, so every number shows without scrolling. -->
      <div class="relative flex flex-col gap-3 max-md:min-h-[calc(100dvh-1.5rem-var(--nav-h))] short:h-[calc(100dvh-1rem-var(--nav-h))] short:min-h-0! short:gap-2">
      <!-- While riding, a phone keeps the sensors and Pause only; on its side they sit on the road. -->
      <header class="flex flex-wrap items-center justify-between gap-2 short:in-data-focus:absolute short:in-data-focus:right-[19rem] short:in-data-focus:bottom-2 short:in-data-focus:left-2 short:in-data-focus:z-30">
        <div class="mr-auto min-w-0 max-sm:flex-[1_1_60%] phone:in-data-focus:hidden">
          <h1 class="truncate font-display text-2xl font-semibold uppercase leading-tight">{{ name() }}</h1>
        </div>
        @if (step() > 1) {
          <span class="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-go/60 px-3.5 text-sm font-medium text-go phone:in-data-focus:hidden" title="Each pause starts a new step.">
            <svg lucideLayers class="size-4" aria-hidden="true"></svg>Step {{ step() }}
          </span>
        }
        <ng-content select="[header]" />
        <!-- On a phone: beside the sensors, or on its own line when the labels are too long. -->
        <div class="flex gap-2 max-sm:flex-auto">
          <!-- Ending is for a paused or finished ride: no End button to hit by mistake while riding. -->
          @if (busy() || finished() || (n.elapsed >= 1 && !n.running)) {
            <button type="button" class="flex-1 justify-center disabled:opacity-50 sm:flex-none" [class]="finished() ? 'btn-go' : 'btn-quiet'" [disabled]="busy() || disabled()" (click)="end.emit()">{{ busy() ? 'Saving…' : finished() ? 'Save ride' : 'End' }}</button>
          }
          @if (start() === 'waiting') {
            <span class="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-line px-5 text-ink-muted tabular-nums sm:flex-none" role="status">{{ countdown() === null ? 'Waiting for the host' : 'Starting in ' + countdown() + ' s' }}</span>
          } @else if (!finished()) {
            <!-- Quiet while riding: the numbers come first. -->
            <button type="button" class="flex-1 justify-center gap-2 disabled:opacity-50 sm:min-w-32 sm:flex-none" [class]="n.running ? 'btn-quiet bg-ground/80' : 'btn-go'" [disabled]="busy() || disabled()" (click)="startPause.emit()">
              @if (n.running) { <svg lucidePause class="size-5" aria-hidden="true"></svg> Pause } @else { @if (start() !== 'connect' && start() !== 'follow') { <svg lucidePlay class="size-5" aria-hidden="true"></svg> } {{ start() === 'connect' ? 'Connect a trainer' : start() === 'follow' ? 'Follow another screen' : n.elapsed ? 'Resume' : start() === 'host' ? 'Start the group ride' : 'Start' }} }
            </button>
          }
        </div>
      </header>

      <div class="relative h-1.5 shrink-0 rounded-full bg-[oklch(0.52_0.04_215)] short:in-data-focus:hidden" role="progressbar" aria-label="Route done" [attr.aria-valuenow]="hud().progress" aria-valuemin="0" aria-valuemax="100">
        <div class="h-full rounded-full bg-go transition-[width] duration-300" [style.width.%]="hud().progress"></div>
        <!-- Once the road is known: before, their place on it would be far off the screen. -->
        @for (x of route() ? rivals() : []; track x.id) {
          <span class="absolute top-1/2 size-3 -translate-1/2 rounded-full border-2 border-ground transition-[left] duration-300" [style.background]="x.color" [style.left.%]="(x.distance / (route()!.distanceM || 1)) * 100" [title]="x.name"></span>
        }
      </div>

      <ng-content select="[notice]" />
      @if (problem()) {
        <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">{{ problem() }}</p>
      }

      <!-- short: a phone on its side keeps the numbers beside the road, not below the screen. -->
      <div class="grid flex-1 gap-3 lg:grid-cols-[1fr_20rem] short:min-h-0 short:grid-cols-[1fr_18rem] short:grid-rows-[minmax(0,1fr)]! short:gap-2" [class]="n.running ? 'max-md:grid-rows-[minmax(7rem,1fr)_auto] low:grid-rows-[minmax(5.5rem,1fr)_auto]!' : 'max-md:grid-rows-[minmax(9rem,1fr)_auto]'">
        <div class="relative md:h-80 lg:h-auto lg:min-h-80 short:h-auto short:min-h-0">
          @if (route(); as r) {
            @if (showMap()) {
              <div class="absolute inset-0 rounded-2xl border border-line bg-ground p-6" role="img" aria-label="The whole route, with everyone on it"><app-route-outline [preview]="r.preview" [dots]="mapDots()" [done]="hud().progress / 100" /></div>
            } @else {
              <app-road-view class="absolute inset-0" [points]="r.points" [distance]="distance()" [cadence]="legs()" [speed]="n.speed" [place]="place()" [full]="full()" [others]="rivals()" />
            }
            <!-- Close up on the road, or the whole route with everyone on it. -->
            <div class="absolute top-3 left-3 z-20">
              <button type="button" class="grid size-11 place-items-center rounded-full border border-line bg-surface/85 text-ink-muted hover:text-ink" [attr.aria-pressed]="showMap()" [attr.aria-label]="showMap() ? 'Show the road' : 'Show the whole route'" [attr.title]="showMap() ? 'Show the road' : 'Show the whole route'" (click)="toggleMap()">
                <svg lucideMap class="size-5" aria-hidden="true"></svg>
              </button>
            </div>
          }
          @if (finished()) {
            <p class="pointer-events-none absolute inset-x-4 top-[max(33%,4.5rem)] mx-auto w-fit rounded-2xl bg-ground/85 px-3 py-1 text-center font-display text-3xl font-semibold uppercase tracking-wide text-go">Finish!</p>
          } @else if (!n.running && !countdown()) {
            <!-- On its own ground: the road runs behind it. -->
            <div class="pointer-events-none absolute inset-x-4 mx-auto w-fit rounded-2xl bg-ground/85 px-3 py-1 text-center text-balance" [class]="n.elapsed ? 'top-[max(33%,4.5rem)]' : 'top-[max(25%,4.5rem)]'">
              <p class="font-display text-3xl font-semibold uppercase tracking-wide text-ink/80">{{ n.elapsed ? 'Paused' : start() === 'host' ? 'Start when everyone is in' : start() === 'waiting' ? 'Waiting for the host' : start() === 'connect' || start() === 'follow' ? 'No trainer yet' : trainer() ? 'Pedal to start' : 'Press Start' }}</p>
              @if (note()) { <p class="text-ink-muted">{{ note() }}</p> }
            </div>
          }
          <ng-content select="[road]" />
        </div>
        <app-live-panel [hud]="hud()" [gear]="n.gear" [disabled]="disabled()" (shift)="shift.emit($event)" />
      </div>
      </div>
      <ng-content />
    </main>
  `,
})
export class RideView {
  readonly name = input.required<string>();
  /** Undefined until the road is loaded. */
  readonly route = input.required<RoutesRoute | undefined>();
  readonly numbers = input.required<RideNumbers>();
  /** Where to draw the rider: moved on every frame, between two updates of the numbers. */
  readonly distance = input.required<number>();
  /** rpm the legs turn at. */
  readonly legs = input(0);
  readonly rivals = input<Rival[]>([]);
  readonly step = input(1);
  readonly finished = input(false);
  readonly trainer = input(false);
  /**
   * Before a group ride starts: its host starts it, the others wait.
   * Without a trainer nothing moves: connect one, or follow the screen that can.
   */
  readonly start = input<'ready' | 'host' | 'waiting' | 'connect' | 'follow'>('ready');
  /** Seconds to a group's shared start. */
  readonly countdown = input<number | null>(null);
  /** Under Paused or Press Start. */
  readonly note = input('');
  readonly problem = input<string | null>(null);
  /** Being saved. */
  readonly busy = input(false);
  /** Nothing can be asked for now. */
  readonly disabled = input(false);
  readonly place = input<{ street: string; area: string } | null>(null);
  readonly full = input(false);
  /** Start, pause or resume, or what start asks for instead. */
  readonly startPause = output<void>();
  readonly end = output<void>();
  /** -1 or 1 gear. */
  readonly shift = output<number>();

  protected readonly hud = computed(() => {
    const n = this.numbers();
    const r = this.route();
    return hudOf({ ...n, total: r?.distanceM ?? 0, grade: r ? gradeAt(r.points, indexAt(r.points, n.distance)) : 0 });
  });

  protected readonly showMap = signal(localStorage.getItem(MAP_KEY) === 'on');
  protected toggleMap(): void {
    this.showMap.update((v) => !v);
    localStorage.setItem(MAP_KEY, this.showMap() ? 'on' : 'off');
  }
  protected readonly mapDots = computed(() => {
    const r = this.route();
    if (!r) return [];
    const at = (d: number) => positionAt(r.points, d);
    return [...this.rivals().map((x) => ({ ...at(x.distance), color: x.color, r: 3.5 })), { ...at(this.distance()), color: 'var(--color-go)', r: 5, me: true }];
  });

  constructor() {
    const root = inject(DOCUMENT).documentElement;
    // While riding, a phone hides the menu: a missed tap on a gear must not leave the ride.
    effect(() => root.toggleAttribute('data-focus', this.numbers().running && !this.disabled()));
    inject(DestroyRef).onDestroy(() => root.removeAttribute('data-focus'));
  }
}
