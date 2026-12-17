import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { LucideBluetooth, LucideChevronDown, LucideChevronUp, LucideHeartPulse, LucidePause, LucidePlay } from '@lucide/angular';
import { ask } from '@core/ui/confirm';

import { RidesService, RoutesService } from '@core/api';
import { ElevationChart } from '../routes/elevation-chart';
import { BANDS, bandOf, gradeAt, indexAt, km, percent, Point, saveRouteSpeed } from '../routes/route-data';
import { GEARS, HR_ZONES, loadProfile, loadRideInProgress, saveRideInProgress, NEUTRAL_GEAR, POWER_ZONES, step, trainerGrade, zoneOf } from './ride-physics';
import { RoadView, positionAt } from './road-view';
import { bluetoothAvailable, connectHeartRate, connectTrainer, Trainer } from './trainer';

/** Live numbers refresh this often; physics uses the real time between ticks. */
const TICK_MS = 250;

@Component({
  selector: 'app-ride-session',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RoadView, ElevationChart, LucideBluetooth, LucideHeartPulse, LucidePlay, LucidePause, LucideChevronUp, LucideChevronDown],
  host: { '(window:keydown)': 'onKey($event)' },
  template: `
    @if (route.error()) {
      <p class="m-6 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">This route could not be loaded. <a routerLink="/routes" class="underline">Choose another</a>.</p>
    }
    @if (route.value(); as r) {
      @let h = hud();
      <main class="mx-auto flex max-w-6xl flex-col gap-3 p-3 md:p-5">
        <header class="flex flex-wrap items-center gap-2">
          <div class="mr-auto min-w-0">
            <h1 class="truncate font-display text-2xl font-semibold uppercase leading-tight">{{ r.name }}</h1>
            <p class="text-sm text-ink-muted tabular-nums">{{ h.done }} of {{ h.total }} km · {{ h.left }} km to go · ↗ {{ h.climbed }} m</p>
          </div>
          @if (bluetooth) {
            <button type="button" class="device" [class.on]="trainerName()" [disabled]="!!trainerName()" [attr.aria-label]="trainerName() ? 'Trainer: ' + trainerName() : 'Connect trainer'" [title]="trainerName() ?? 'Connect trainer'" (click)="pairTrainer()">
              <svg lucideBluetooth class="size-5" aria-hidden="true"></svg><span class="hidden sm:inline">Trainer</span>
            </button>
            <button type="button" class="device" [class.on]="hrName()" [disabled]="!!hrName()" [attr.aria-label]="hrName() ? 'Heart rate: ' + hrName() : 'Connect heart rate'" [title]="hrName() ?? 'Connect heart rate'" (click)="pairHeartRate()">
              <svg lucideHeartPulse class="size-5" aria-hidden="true"></svg><span class="hidden sm:inline">HR</span>
            </button>
          }
          <button type="button" class="btn-quiet disabled:opacity-50" [disabled]="saving() || elapsed() < 1" (click)="end(r.id)">{{ saving() ? 'Saving…' : 'End' }}</button>
          @if (!finished()) {
            <button type="button" class="btn-go min-w-32 justify-center gap-2" (click)="running.set(!running())">
              @if (running()) { <svg lucidePause class="size-5" aria-hidden="true"></svg> Pause } @else { <svg lucidePlay class="size-5" aria-hidden="true"></svg> {{ elapsed() ? 'Resume' : 'Start' }} }
            </button>
          }
        </header>

        <div class="h-1.5 overflow-hidden rounded-full bg-raised" role="progressbar" aria-label="Route done" [attr.aria-valuenow]="h.progress" aria-valuemin="0" aria-valuemax="100">
          <div class="h-full rounded-full bg-go transition-[width] duration-300" [style.width.%]="h.progress"></div>
        </div>

        @if (problem()) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">{{ problem() }}</p>
        }

        <div class="grid gap-3 lg:grid-cols-[1fr_20rem]">
          <div class="relative h-72 sm:h-80 lg:h-auto lg:min-h-80">
            <app-road-view class="absolute inset-0" [points]="r.points" [distance]="smoothDistance()" [cadence]="legCadence()" [speed]="speed()" [place]="place()" [full]="profile.fullRoad" />
            @if (!running() && !finished()) {
              <p class="pointer-events-none absolute inset-x-0 top-1/3 text-center font-display text-3xl font-semibold uppercase tracking-wide text-ink/80">{{ elapsed() ? 'Paused' : trainerName() ? 'Pedal to start' : 'Press Start' }}</p>
            }
            @if (finished()) {
              <p class="pointer-events-none absolute inset-x-0 top-1/3 text-center font-display text-3xl font-semibold uppercase tracking-wide text-go">Finish! Press End to save</p>
            }
          </div>

          <section class="flex flex-col overflow-hidden rounded-2xl border border-line bg-surface" aria-label="Live numbers">
            <div class="relative px-4 pt-3 pb-3">
              <div class="absolute inset-0 opacity-15 transition-colors duration-700" [style.background]="'linear-gradient(135deg, ' + h.pz.color + ', transparent 70%)'"></div>
              <p class="relative flex items-center justify-between text-sm text-ink-muted">
                Power
                <span class="rounded-full px-2.5 py-0.5 text-xs font-semibold text-ground" [style.background]="h.pz.color">Z{{ h.pz.n }} {{ h.pz.name }}</span>
              </p>
              <p class="relative font-display text-7xl leading-none font-semibold tabular-nums">{{ h.power }}<span class="ml-1 text-3xl text-ink-muted">W</span></p>
              <ol class="relative mt-3 flex gap-1" aria-hidden="true">
                @for (z of powerZones; track z.n) {
                  <li class="h-1.5 flex-1 rounded-full transition-opacity" [style.background]="z.color" [style.opacity]="z.n === h.pz.n ? 1 : 0.18"></li>
                }
              </ol>
              <p class="relative mt-1 text-sm text-ink-muted tabular-nums">{{ h.powerPct }} % of FTP</p>
            </div>

            <dl class="grid grid-cols-3 divide-x divide-line border-y border-line">
              <div class="px-4 py-3">
                <dt class="flex items-center gap-1.5 text-sm text-ink-muted">
                  @if (h.hr) { <span class="size-2 rounded-full" [style.background]="h.hz.color"></span> }HR
                </dt>
                <dd class="font-display text-4xl font-semibold tabular-nums">{{ h.hr || '–' }}</dd>
                <dd class="text-xs text-ink-muted">{{ h.hr ? 'Z' + h.hz.n + ' · ' + h.hrPct + ' %' : 'bpm' }}</dd>
              </div>
              <div class="px-4 py-3">
                <dt class="text-sm text-ink-muted">Cadence</dt>
                <dd class="font-display text-4xl font-semibold tabular-nums">{{ h.cadence || '–' }}</dd>
                <dd class="text-xs text-ink-muted">rpm</dd>
              </div>
              <div class="px-4 py-3">
                <dt class="text-sm text-ink-muted">Speed</dt>
                <dd class="font-display text-4xl font-semibold tabular-nums">{{ h.speed }}</dd>
                <dd class="text-xs text-ink-muted">km/h · avg {{ h.avg }}</dd>
              </div>
            </dl>

            <p class="flex justify-between gap-2 border-b border-line px-4 py-2 text-sm text-ink-muted tabular-nums">
              <span><span class="font-semibold text-ink">{{ h.done }}</span> km done</span>
              <span><span class="font-semibold text-ink">{{ h.left }}</span> to go</span>
              <span>of <span class="font-semibold text-ink">{{ h.total }}</span> · ↗ {{ h.climbed }} m</span>
            </p>

            <div class="flex items-center gap-4 border-b border-line px-5 py-3">
              <div class="flex-1">
                <p class="text-sm text-ink-muted">Grade</p>
                <p class="font-display text-4xl font-semibold tabular-nums" [style.color]="h.gradeColor">{{ h.grade }}<span class="ml-1 text-2xl text-ink-muted">%</span></p>
              </div>
              <div class="text-right">
                <p class="text-sm text-ink-muted">Time</p>
                <p class="font-display text-4xl font-semibold tabular-nums">{{ h.time }}</p>
              </div>
            </div>

            <div class="mt-auto flex items-stretch gap-2 p-3">
              <button type="button" class="shift" aria-label="Easier gear" [disabled]="gear() <= 1" (click)="shift(-1)">
                <svg lucideChevronDown class="size-7" aria-hidden="true"></svg>
              </button>
              <div class="flex-1 text-center">
                <p class="text-xs text-ink-muted">Gear <span class="hidden md:inline">· ↑ ↓</span></p>
                <p class="font-display text-4xl leading-none font-semibold tabular-nums" aria-live="polite">{{ gear() }}</p>
                <ol class="mx-auto mt-1.5 flex max-w-40 gap-0.5" aria-hidden="true">
                  @for (g of gearSteps; track g) {
                    <li class="h-1 flex-1 rounded-full" [class.bg-go]="g <= gear()" [class.bg-raised]="g > gear()"></li>
                  }
                </ol>
                @if (h.trainerGrade !== null) { <p class="mt-1 text-xs text-ink-muted">trainer {{ h.trainerGrade }} %</p> }
              </div>
              <button type="button" class="shift" aria-label="Harder gear" [disabled]="gear() >= gears" (click)="shift(1)">
                <svg lucideChevronUp class="size-7" aria-hidden="true"></svg>
              </button>
            </div>
          </section>
        </div>

        @if (!trainerName()) {
          <label class="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-4 py-2 text-sm text-ink-muted">
            No trainer: ride at a set power
            <input type="range" min="0" max="600" step="5" class="flex-1 accent-(--color-go)" [value]="power()" (input)="power.set($any($event.target).valueAsNumber)" />
            <span class="w-14 text-right text-ink tabular-nums">{{ power() }} W</span>
          </label>
        }

        <div class="rounded-2xl border border-line bg-surface p-2">
          <app-elevation-chart [points]="r.points" [speed]="avgSpeed()" [cursor]="index()" />
        </div>
      </main>
    } @else if (!route.error()) {
      <p class="m-6 text-ink-muted">Loading the route…</p>
    }
  `,
  styles: `
    .device {
      display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.75rem; padding: 0 0.875rem;
      border: 1px solid var(--color-line); border-radius: 9999px; color: var(--color-ink-muted);
    }
    .device:hover:not(:disabled) { border-color: var(--color-ink); color: var(--color-ink); }
    .device.on { border-color: var(--color-go); color: var(--color-go); }
    .shift {
      display: grid; place-items: center; width: 4.5rem; border-radius: 1rem; background: var(--color-raised);
      transition: background 0.15s, transform 0.08s;
    }
    .shift:hover:not(:disabled) { background: var(--color-line); }
    .shift:active:not(:disabled) { transform: scale(0.95); }
    .shift:disabled { opacity: 0.35; }
  `,
})
export class RideSession {
  private readonly routes = inject(RoutesService);
  private readonly rides = inject(RidesService);
  private readonly router = inject(Router);
  /** From the URL (withComponentInputBinding). */
  readonly id = input.required<string>();

  protected readonly route = rxResource({ params: () => this.id(), stream: ({ params }) => this.routes.getRoute(params) });
  protected readonly bluetooth = bluetoothAvailable();
  protected readonly gears = GEARS;
  protected readonly profile = loadProfile();
  protected readonly place = signal<{ street: string; area: string } | null>(null);
  private placeAt = -Infinity;
  private placeBusy = false;

  protected readonly running = signal(false);
  protected readonly finished = signal(false);
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly trainerName = signal<string | null>(null);
  protected readonly hrName = signal<string | null>(null);
  private trainer?: Trainer;
  private hrDisconnect?: () => void;

  protected readonly power = signal(0);
  /** 3-second smoothed power, what the rider reads. */
  private readonly power3s = signal(0);
  private readonly cadence = signal(0);
  private readonly heartRate = signal(0);
  protected readonly gear = signal(NEUTRAL_GEAR);
  /** m/s */
  protected readonly speed = signal(0);
  protected readonly distance = signal(0);
  /** Moving time, in seconds. */
  protected readonly elapsed = signal(0);
  private readonly climbed = signal(0);
  private startedAt?: Date;
  private sums = { power: 0, cadence: 0, hr: 0, hrTime: 0, maxPower: 0, maxHr: 0 };
  private lastEle?: number;
  private lastTick = performance.now();
  private restored = false;
  /** Distance moved on between physics ticks every frame, so the road glides instead of stepping. */
  protected readonly smoothDistance = signal(0);
  private sentGrade = NaN;

  protected readonly index = computed(() => {
    const r = this.route.value();
    return r ? indexAt(r.points, this.distance()) : null;
  });
  private readonly grade = computed(() => {
    const r = this.route.value();
    const i = this.index();
    return r && i !== null ? gradeAt(r.points, i) : 0;
  });
  /** The trainer's cadence, or a steady 85 when riding without one. */
  protected readonly legCadence = computed(() => (this.running() ? this.cadence() || (this.speed() > 0.5 ? 85 : 0) : 0));
  protected readonly avgSpeed = computed(() => (this.elapsed() > 0 ? (this.distance() / this.elapsed()) * 3.6 : 0));

  protected readonly powerZones = POWER_ZONES;
  protected readonly gearSteps = Array.from({ length: GEARS }, (_, i) => i + 1);

  /** Everything the instrument panel reads, worked out once per change. */
  protected readonly hud = computed(() => {
    const r = this.route.value();
    const p = this.running() ? this.power3s() : 0;
    const hr = this.heartRate();
    const g = this.grade();
    const total = r?.distanceM || 1;
    return {
      power: Math.round(p),
      powerPct: Math.round((p / this.profile.ftp) * 100),
      pz: zoneOf(POWER_ZONES, p, this.profile.ftp),
      hr,
      hrPct: Math.round((hr / this.profile.maxHr) * 100),
      hz: zoneOf(HR_ZONES, hr, this.profile.maxHr),
      cadence: Math.round(this.cadence()),
      speed: (this.running() ? this.speed() * 3.6 : 0).toFixed(1),
      avg: this.avgSpeed().toFixed(1),
      grade: percent(g),
      gradeColor: BANDS[bandOf(g)].color,
      trainerGrade: this.gear() === NEUTRAL_GEAR ? null : percent(trainerGrade(g, this.gear())),
      time: clock(this.elapsed()),
      done: km(this.distance()),
      total: km(total),
      left: km(Math.max(0, total - this.distance())),
      climbed: Math.round(this.climbed()),
      progress: Math.min(100, (this.distance() / total) * 100),
    };
  });

  constructor() {
    const timer = setInterval(() => this.tick(), TICK_MS);
    let frame = 0;
    const draw = () => {
      const total = this.route.value()?.distanceM ?? 0;
      const ahead = this.running() ? (this.speed() * (performance.now() - this.lastTick)) / 1000 : 0;
      this.smoothDistance.set(Math.min(total, this.distance() + ahead));
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      cancelAnimationFrame(frame);
      this.persist();
      this.trainer?.disconnect();
      this.hrDisconnect?.();
    });
  }

  private tick(): void {
    const now = performance.now();
    const dt = Math.min(2, (now - this.lastTick) / 1000); // a throttled background tab must not teleport the rider
    this.lastTick = now;
    const r = this.route.value();
    // Paused: the numbers hold still, whatever the trainer or the slider says.
    if (this.running()) this.power3s.update((p) => p + (this.power() - p) * Math.min(1, dt / 3));
    if (r && !this.restored) this.restore(r.id);
    if (r) void this.updatePlace(r.points);
    if (!r || !this.running() || this.finished()) return;
    this.startedAt ??= new Date();

    const mass = this.profile.weightKg + this.profile.bikeKg;
    const v = step(this.speed(), this.power(), this.grade(), mass, dt);
    this.speed.set(v);
    if (v > 0.3 || this.power() > 0) {
      this.elapsed.update((t) => t + dt);
      const s = this.sums;
      s.power += this.power() * dt;
      s.cadence += this.cadence() * dt;
      if (this.heartRate()) { s.hr += this.heartRate() * dt; s.hrTime += dt; }
      s.maxPower = Math.max(s.maxPower, this.power());
      s.maxHr = Math.max(s.maxHr, this.heartRate());
    }
    const d = Math.min(r.distanceM, this.distance() + v * dt);
    this.distance.set(d);
    const ele = positionAt(r.points, d).ele;
    if (this.lastEle !== undefined && ele > this.lastEle) this.climbed.update((c) => c + ele - this.lastEle!);
    this.lastEle = ele;

    // Tell the trainer only real changes, so its queue stays short.
    const tg = Math.round(trainerGrade(this.grade(), this.gear()) * 10) / 10;
    if (this.trainer && tg !== this.sentGrade) {
      this.sentGrade = tg;
      this.trainer.setGrade(tg);
    }
    if (d >= r.distanceM) {
      this.finished.set(true);
      this.running.set(false);
    }
    this.persist();
  }

  /**
   * Street and area from OpenStreetMap's Nominatim, every 250 m: well under its one-request-a-second limit.
   * Only when the rider turned it on in Settings, since it sends the position to OpenStreetMap.
   */
  private async updatePlace(points: Point[]): Promise<void> {
    const d = this.distance();
    if (!this.profile.showPlaces || this.placeBusy || Math.abs(d - this.placeAt) < 250) return;
    this.placeBusy = true;
    this.placeAt = d;
    const p = positionAt(points, d);
    try {
      // fetch, not HttpClient: the auth interceptor must not hand our token to a third party.
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&lat=${p.lat.toFixed(5)}&lon=${p.lon.toFixed(5)}`);
      const a: Record<string, string> = (await res.json()).address ?? {};
      const area = [a['neighbourhood'] ?? a['suburb'] ?? a['quarter'] ?? a['hamlet'], a['village'] ?? a['town'] ?? a['city'] ?? a['municipality']];
      this.place.set({ street: a['road'] ?? a['pedestrian'] ?? a['path'] ?? '', area: [...new Set(area.filter(Boolean))].join(', ') });
    } catch {
      // Offline or refused: keep the last place shown.
    } finally {
      this.placeBusy = false;
    }
  }

  /** Picks the ride up where it was left, paused, if it was on this route. */
  private restore(routeId: string): void {
    this.restored = true;
    const saved = loadRideInProgress();
    if (saved?.routeId !== routeId) return;
    this.distance.set(saved.distance);
    this.elapsed.set(saved.elapsed);
    this.climbed.set(saved.climbed);
    this.gear.set(saved.gear);
    this.finished.set(saved.finished);
    this.startedAt = new Date(saved.startedAt);
    this.sums = saved.sums;
  }

  private persist(): void {
    const r = this.route.value();
    if (!r || !this.startedAt || this.saving()) return;
    saveRideInProgress({
      routeId: r.id,
      routeName: r.name,
      distance: this.distance(),
      elapsed: this.elapsed(),
      climbed: this.climbed(),
      gear: this.gear(),
      startedAt: this.startedAt.toISOString(),
      finished: this.finished(),
      sums: this.sums,
    });
  }

  protected shift(by: number): void {
    this.gear.update((g) => Math.max(1, Math.min(GEARS, g + by)));
  }

  protected onKey(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'ArrowUp') this.shift(1);
    else if (e.key === 'ArrowDown') this.shift(-1);
    else return;
    e.preventDefault();
  }

  protected async pairTrainer(): Promise<void> {
    this.problem.set(null);
    try {
      this.trainer = await connectTrainer(
        (d) => {
          if (d.power !== undefined) this.power.set(Math.max(0, d.power));
          // First pedal stroke starts a new ride; a paused one waits for Resume.
          if (d.power && !this.startedAt && !this.running()) this.running.set(true);
          if (d.cadence !== undefined) this.cadence.set(d.cadence);
          if (d.heartRate && !this.hrName()) this.heartRate.set(d.heartRate);
        },
        () => {
          this.trainer = undefined;
          this.trainerName.set(null);
          this.power.set(0);
          this.problem.set('The trainer disconnected. Connect it again to carry on.');
        },
      );
      this.sentGrade = NaN;
      this.trainerName.set(this.trainer.name);
    } catch (e) {
      if ((e as Error).name !== 'NotFoundError') this.problem.set('The trainer could not be connected. Wake it up and try again.');
    }
  }

  protected async pairHeartRate(): Promise<void> {
    this.problem.set(null);
    try {
      const hr = await connectHeartRate(
        (bpm) => this.heartRate.set(bpm),
        () => {
          this.hrName.set(null);
          this.heartRate.set(0);
        },
      );
      this.hrDisconnect = hr.disconnect;
      this.hrName.set(hr.name);
    } catch (e) {
      if ((e as Error).name !== 'NotFoundError') this.problem.set('The heart-rate source could not be connected. Turn on broadcasting and try again.');
    }
  }

  protected async end(routeId: string): Promise<void> {
    if (!this.finished() && !(await ask('End this ride and save it to your history?', 'End and save', 'Keep riding'))) return;
    this.running.set(false);
    this.saving.set(true);
    const t = this.elapsed();
    const s = this.sums;
    this.rides
      .saveRide({
        routeId,
        startedAt: (this.startedAt ?? new Date()).toISOString(),
        durationS: t,
        distanceM: this.distance(),
        elevationGainM: this.climbed(),
        avgPowerW: s.power / t,
        maxPowerW: s.maxPower,
        avgCadenceRpm: s.cadence / t,
        avgHrBpm: s.hrTime ? s.hr / s.hrTime : 0,
        maxHrBpm: s.maxHr,
        completed: this.finished(),
      })
      .subscribe({
        next: (ride) => {
          // The route's planned speed follows the latest ride.
          saveRouteSpeed(routeId, Math.round(ride.avgSpeedKmh * 10) / 10);
          saveRideInProgress(null);
          this.router.navigate(['/rides']);
        },
        error: () => {
          this.saving.set(false);
          this.problem.set('The ride could not be saved. Check the connection and press End ride again.');
        },
      });
  }
}

/** "1:02:05" or "12:05". */
function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
}
