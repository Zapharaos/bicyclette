import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, ElementRef, computed, effect, inject, input, isDevMode, LOCALE_ID, signal, untracked, viewChild } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { LucideChevronDown, LucideChevronUp, LucideLayers, LucideMap, LucideMerge, LucidePause, LucidePlay, LucideUsers, LucideX } from '@lucide/angular';
import { ask } from '@core/ui/confirm';
import { keepAwake } from '@core/ui/keep-awake';

import { FriendsService, GroupRidesService, GroupridesState, RidesService, RoutesGhost, RoutesService } from '@core/api';
import { map, timeout } from 'rxjs';
import { CurrentUser } from '@core/auth/current-user';
import { ElevationChart } from '../routes/elevation-chart';
import { RouteOutline } from '../routes/route-outline';
import { BANDS, bandOf, gradeAt, indexAt, km, percent, Point, saveRouteSpeed, shortDuration } from '../routes/route-data';
import { clock, GEARS, HR_ZONES, loadGhostChoice, loadProfile, loadRideInProgress, saveGhostChoice, loadSamples, mergeSteps, saveRideInProgress, saveSamples, NEUTRAL_GEAR, POWER_ZONES, Sample, Step, step, stepSamples, stepsOf, trainerGrade, zoneOf } from './ride-physics';
import { RoadView, positionAt } from './road-view';
import { RideExport, StepExport } from '../rides/ride-export';
import { DatePipe, formatDate } from '@angular/common';
import { SensorKind, Sensors } from './trainer';
import { SensorStatus } from './devices';
import { SCREEN_ID } from './live-ride';
import { GHOST_COLOR, RIVAL_COLORS, Rival, ghostDistance } from './rivals';

/** Live numbers refresh this often; physics uses the real time between ticks. */
const TICK_MS = 250;
/** Samples go to storage this often, not every tick: a long ride's list is large. */
const SAVE_SAMPLES_MS = 10_000;
/** The ride is shared with the other devices this often; their gear changes and pauses come back in the answer. */
const LIVE_MS = 500;

const LOST: Record<SensorKind, string> = {
  trainer: 'The trainer dropped out and could not reconnect. Wake it up and connect it again.',
  hr: 'The heart-rate strap dropped out and could not reconnect.',
  cadence: 'The cadence sensor dropped out and could not reconnect.',
};

@Component({
  selector: 'app-ride-session',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, RoadView, ElevationChart, SensorStatus, LucidePlay, LucidePause, LucideLayers, LucideMerge, RideExport, LucideChevronUp, LucideChevronDown, LucideUsers, LucideX, LucideMap, RouteOutline],
  host: { '(window:keydown)': 'onKey($event)' },
  template: `
    @if (route.error()) {
      <p class="m-6 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">This route could not be loaded. <a routerLink="/routes" class="underline">Choose another</a>.</p>
    }
    @if (route.value(); as r) {
      @let h = hud();
      <main class="mx-auto flex max-w-6xl flex-col gap-3 p-3 md:p-5 short:gap-2 short:p-2">
        <header class="flex flex-wrap items-center gap-2 short:in-data-focus:hidden">
          <div class="mr-auto min-w-0">
            <h1 class="truncate font-display text-2xl font-semibold uppercase leading-tight">{{ r.name }}</h1>
          </div>
          @if (part() > 1) {
            <span class="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-go/60 px-3.5 text-sm font-medium text-go" title="Each pause starts a new step. See the steps below the ride.">
              <svg lucideLayers class="size-4" aria-hidden="true"></svg>Step {{ part() }}
            </span>
          }
          @if (!elapsed() && !finished()) {
            <button type="button" class="relative grid size-11 place-items-center rounded-full border border-line text-ink-muted hover:bg-raised hover:text-ink" (click)="openOptions()" aria-haspopup="dialog" aria-label="Ghost and friends" title="Ghost and friends">
              <svg lucideUsers class="size-5" aria-hidden="true"></svg>
              @if (ghost() || group()) { <span class="absolute top-1 right-1 size-2.5 rounded-full bg-go" aria-hidden="true"></span> }
            </button>
          }
          @if (sensors.available) {
            <app-sensor-status />
          }
          <div class="flex basis-full gap-2 sm:basis-auto">
            <!-- Ending is for a paused or finished ride: no End button to hit by mistake while riding. -->
            @if (saving() || finished() || (elapsed() >= 1 && !running())) {
              <button type="button" class="btn-quiet flex-1 justify-center disabled:opacity-50 sm:flex-none" [disabled]="saving()" (click)="end(r.id)">{{ saving() ? 'Saving…' : 'End' }}</button>
            }
            @if (waitingForGroup()) {
              @if (canStartGroup()) {
                <button type="button" class="btn-go flex-1 justify-center sm:flex-none" (click)="startGroup()">Start the group ride</button>
              } @else {
                <span class="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-line px-5 text-ink-muted tabular-nums sm:flex-none" role="status">{{ countdown() === null ? 'Waiting for the host' : 'Starting in ' + countdown() + ' s' }}</span>
              }
            } @else if (!finished()) {
              <button type="button" class="btn-go flex-1 justify-center gap-2 sm:min-w-32 sm:flex-none" (click)="toggleRun()">
                @if (running()) { <svg lucidePause class="size-5" aria-hidden="true"></svg> Pause } @else { <svg lucidePlay class="size-5" aria-hidden="true"></svg> {{ elapsed() ? 'Resume' : 'Start' }} }
              </button>
            }
          </div>
        </header>

        <div class="relative h-1.5 shrink-0 rounded-full bg-raised short:in-data-focus:hidden" role="progressbar" aria-label="Route done" [attr.aria-valuenow]="h.progress" aria-valuemin="0" aria-valuemax="100">
          <div class="h-full rounded-full bg-go transition-[width] duration-300" [style.width.%]="h.progress"></div>
          @for (x of rivals(); track x.id) {
            <span class="absolute top-1/2 size-3 -translate-1/2 rounded-full border-2 border-ground transition-[left] duration-300" [style.background]="x.color" [style.left.%]="(x.distance / (r.distanceM || 1)) * 100" [title]="x.name"></span>
          }
        </div>

        @if (ghostResult(); as res) {
          <p class="rounded-xl border border-go/60 bg-go/10 px-4 py-2 font-medium" role="status">{{ res }}</p>
        }

        @if (problem()) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">{{ problem() }}</p>
        }

        <!-- short: a phone on its side keeps the numbers beside the road, not below the screen. -->
        <div class="grid gap-3 lg:grid-cols-[1fr_20rem] short:h-[calc(100dvh-1rem)] short:grid-cols-[1fr_18rem] short:gap-2">
          <!-- On a phone on its side, a tap on the road brings the header and menu back while riding. -->
          <div class="relative h-72 sm:h-80 lg:h-auto lg:min-h-80 short:h-auto short:min-h-0">
            @if (running()) {
              <button type="button" class="absolute inset-0 z-10 hidden short:block" [attr.aria-label]="showTop() ? 'Hide the controls' : 'Show the controls'" (click)="showTop.update((v) => !v)">
                <span class="absolute top-2 left-2 hidden min-h-11 items-center rounded-full border border-line bg-surface/80 px-3.5 text-sm text-ink-muted short:in-data-focus:inline-flex">Controls</span>
              </button>
            }
            @if (showMap()) {
              <div class="absolute inset-0 rounded-2xl border border-line bg-ground p-6" role="img" aria-label="The whole route, with everyone on it"><app-route-outline [preview]="r.preview" [dots]="mapDots()" /></div>
            } @else {
              <app-road-view class="absolute inset-0" [points]="r.points" [distance]="smoothDistance()" [cadence]="legCadence()" [speed]="speed()" [place]="place()" [full]="profile.fullRoad" [others]="rivals()" />
            }
            @if (!running() && !finished()) {
              @if (elapsed()) {
                <p class="pointer-events-none absolute inset-x-0 top-1/3 text-center font-display text-3xl font-semibold uppercase tracking-wide text-ink/80">Paused</p>
                <p class="pointer-events-none absolute inset-x-0 top-1/3 mt-12 text-center text-ink-muted">Resuming starts step {{ part() + 1 }}. You can merge it back below.</p>
              } @else if (!countdown()) {
                <div class="pointer-events-none absolute inset-x-0 top-1/4 text-center">
                  <p class="font-display text-3xl font-semibold uppercase tracking-wide text-ink/80">{{ waitingForGroup() ? (groupState()?.host ? 'Start when everyone is in' : 'Waiting for the host') : trainerName() ? 'Pedal to start' : 'Press Start' }}</p>
                  @if (setup(); as line) { <p class="mt-1 text-ink-muted">{{ line }}</p> }
                </div>
              }
            }
            @if (go(); as n) {
              <div class="veil pointer-events-none absolute inset-0 z-30 grid place-items-center overflow-hidden rounded-2xl border border-line bg-ground/40 backdrop-blur-[3px]" aria-live="assertive">
                @for (k of [n]; track k) { <span class="countdown font-display">{{ k }}</span> }
              </div>
            }
            <!-- Close up on the road, or the whole route with everyone on it. -->
            <div class="absolute top-3 left-3 z-20">
              <button type="button" class="grid size-11 place-items-center rounded-full border border-line bg-surface/85 text-ink-muted hover:text-ink" [attr.aria-pressed]="showMap()" [attr.aria-label]="showMap() ? 'Show the road' : 'Show the whole route'" [attr.title]="showMap() ? 'Show the road' : 'Show the whole route'" (click)="toggleMap()">
                <svg lucideMap class="size-5" aria-hidden="true"></svg>
              </button>
            </div>
            @if (finished()) {
              <p class="pointer-events-none absolute inset-x-0 top-1/3 text-center font-display text-3xl font-semibold uppercase tracking-wide text-go">Finish! Press End to save</p>
            }
          </div>

          <section class="live flex flex-col overflow-hidden rounded-2xl border border-line bg-surface short:min-h-0 short:overflow-y-auto" aria-label="Live numbers">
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

        <!-- Without a trainer, a set power stands in: for trying the app while developing it. -->
        @if (!trainerName() && dev) {
          <label class="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-4 py-2 text-sm text-ink-muted">
            No trainer: ride at a set power
            <input type="range" min="0" max="600" step="5" class="flex-1 accent-(--color-go)" [value]="power()" (input)="power.set($any($event.target).valueAsNumber)" />
            <span class="w-14 text-right text-ink tabular-nums">{{ power() }} W</span>
          </label>
        }

        @if (steps().length) {
          <section class="rounded-2xl border border-line bg-surface" aria-labelledby="steps-title">
            <h2 id="steps-title" class="border-b border-line px-4 py-2.5 text-sm font-medium text-ink-muted">Steps · every pause starts one; merge the ones that belong together</h2>
            <ol>
              @for (s of steps(); track s.n) {
                @if (s.pauseBeforeS) {
                  <li class="flex items-center gap-3 border-t border-dashed border-line bg-ground/40 px-4 py-1 text-sm text-ink-muted">
                    <span class="mr-auto">Pause · {{ duration(s.pauseBeforeS) }}</span>
                    <button type="button" class="merge" [attr.aria-label]="'Merge steps ' + (s.n - 1) + ' and ' + s.n" title="Merge the steps around this pause" (click)="merge(s.n - 1)">
                      <svg lucideMerge class="size-4" aria-hidden="true"></svg>Merge
                    </button>
                  </li>
                }
                <li class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 tabular-nums first:border-t-0">
                  <span class="w-16 font-display text-lg font-semibold uppercase">Step {{ s.n }}</span>
                  <span class="text-sm text-ink-muted">{{ s.start * 1000 | date: 'EEE d MMM, HH:mm' }}–{{ s.end * 1000 | date: 'HH:mm' }}</span>
                  <span class="mr-auto text-sm"><span class="font-semibold">{{ km(s.distanceM) }}</span> km · {{ duration(s.movingS) }}</span>
                  @if (running() && s.n === part()) {
                    <span class="inline-flex min-h-11 items-center text-sm font-medium text-go">Riding now</span>
                  } @else {
                    <app-ride-export [step]="stepExport(r.name, s)" />
                  }
                </li>
              }
            </ol>
          </section>
        }

        <dialog #options class="options m-auto w-[min(30rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink backdrop:bg-ground/80 backdrop:backdrop-blur-sm" aria-labelledby="options-title">
          <header class="flex items-center gap-3 border-b border-line px-5 py-4">
            <h2 id="options-title" class="flex-1 font-display text-2xl font-semibold uppercase">Ghost &amp; friends</h2>
            <button type="button" class="grid size-11 place-items-center rounded-full text-ink-muted hover:bg-raised hover:text-ink" aria-label="Close" (click)="options.close()">
              <svg lucideX class="size-5" aria-hidden="true"></svg>
            </button>
          </header>

          <section class="px-5 py-4" aria-labelledby="ghost-title">
            <h3 id="ghost-title" class="text-sm font-medium text-ink-muted">Race a ghost</h3>
            @if (ghosts.value()?.length) {
              <ul class="mt-2 max-h-48 overflow-y-auto rounded-xl border border-line">
                @for (g of ghostChoices(); track g.id) {
                  <li class="border-b border-line last:border-0">
                    <label class="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-raised has-checked:bg-go/10">
                      <input type="radio" name="ghost" class="accent-(--color-go)" [checked]="(ghost()?.id ?? '') === g.id" (change)="pickGhost(g.id)" />
                      <span class="min-w-0 flex-1 truncate">{{ g.label }}</span>
                      <span class="text-sm text-ink-muted tabular-nums">{{ g.detail }}</span>
                    </label>
                  </li>
                }
              </ul>
            } @else {
              <p class="mt-1 text-sm text-ink-muted">Nobody has ridden this road yet: your next ride here becomes one.</p>
            }
          </section>

          <section class="border-t border-line px-5 py-4" aria-labelledby="friends-title">
            <h3 id="friends-title" class="text-sm font-medium text-ink-muted">{{ group() ? 'Riding together' : 'Ride with friends' }}</h3>
            @if (group()) {
              <ul class="mt-2 flex flex-wrap gap-2 text-sm">
                @for (x of groupState()?.riders ?? []; track x.id) {
                  <li class="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1">
                    <span class="size-2 rounded-full" [class.bg-go]="x.live" [class.bg-ink-muted]="!x.live"></span>{{ x.displayName }}
                  </li>
                }
              </ul>
              <p class="mt-2 text-sm text-ink-muted">Friends you invited join from their Friends page.</p>
            } @else if (friends.value()?.length) {
              <input type="search" placeholder="Find a friend" class="mt-2 min-h-11 w-full rounded-xl border border-line bg-raised px-3 focus:border-go focus:outline-none" [value]="friendQuery()" (input)="friendQuery.set($any($event.target).value)" aria-label="Find a friend" />
              <ul class="mt-2 max-h-56 overflow-y-auto rounded-xl border border-line">
                @for (f of shownFriends(); track f.id) {
                  <li class="border-b border-line last:border-0">
                    <label class="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-raised has-checked:bg-go/10">
                      <input type="checkbox" class="accent-(--color-go)" [checked]="invited().has(f.id)" (change)="toggleInvite(f.id)" />
                      <span class="grid size-7 place-items-center rounded-full bg-raised text-sm font-semibold text-go" aria-hidden="true">{{ f.displayName.charAt(0) }}</span>
                      <span class="min-w-0 flex-1 truncate">{{ f.displayName }}</span>
                    </label>
                  </li>
                } @empty {
                  <li class="px-3 py-2 text-sm text-ink-muted">No friend by that name.</li>
                }
              </ul>
            } @else {
              <p class="mt-1 text-sm text-ink-muted">Add friends on the Friends page to ride together.</p>
            }
          </section>

          <footer class="flex justify-end gap-2 border-t border-line px-5 py-4">
            @if (!group() && invited().size) {
              <button type="button" class="btn-go disabled:opacity-60" [disabled]="inviting()" (click)="invite(r.id)">Invite {{ invited().size }} and open the lobby</button>
            } @else {
              <button type="button" class="btn-go" (click)="options.close()">Done</button>
            }
          </footer>
        </dialog>

        <div class="rounded-2xl border border-line bg-surface p-2">
          <app-elevation-chart [points]="r.points" [speed]="avgSpeed()" [cursor]="index()" [riders]="rivals()" />
        </div>
      </main>
    } @else if (!route.error()) {
      <p class="m-6 text-ink-muted">Loading the route…</p>
    }
  `,
  styles: `
    /* A phone on its side: the live numbers fit beside the road without scrolling. */
    @media (max-height: 480px) {
      .live .text-7xl { font-size: 2.5rem; }
      .live .mt-3 { margin-top: 0.375rem; }
      .live .size-7 { width: 1.25rem; height: 1.25rem; }
      .live .text-4xl { font-size: 1.75rem; }
      .live .py-3 { padding-block: 0.375rem; }
      .live .pt-3 { padding-top: 0.5rem; }
      .live .p-3 { padding: 0.5rem; }
    }
    /* The countdown, over the road and the rider: each number pops in and fades as the next comes. */
    .countdown {
      font-size: clamp(7rem, 30vh, 15rem); font-weight: 700; line-height: 1; letter-spacing: -0.02em;
      color: var(--color-go);
      animation: count 1s cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }
    @keyframes count {
      0% { transform: scale(1.7); opacity: 0; }
      25% { transform: scale(1); opacity: 1; }
      100% { transform: scale(0.94); opacity: 1; }
    }
    .veil { animation: veil 0.3s ease-out both; }
    @keyframes veil { from { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .countdown, .veil { animation: none; } }
    .options[open] { animation: rise 0.18s ease-out; }
    @keyframes rise { from { transform: translateY(0.75rem); opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .options[open] { animation: none; } }
    .merge {
      display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.75rem; padding: 0 0.75rem;
      border-radius: 9999px; color: var(--color-ink-muted); transition: background 0.15s, color 0.15s;
    }
    .merge:hover { background: var(--color-raised); color: var(--color-go); }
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
  /** Your rides and friends' on this road, to race as a ghost. */
  protected readonly ghosts = rxResource({ params: () => this.id(), stream: ({ params }) => this.rides.listGhosts(params) });
  protected readonly ghost = signal<RoutesGhost | null>(null);
  /** ?group= in a group ride: friends ride the same road at the same time. */
  readonly group = input<string>();
  private readonly groupApi = inject(GroupRidesService);
  private readonly me = inject(CurrentUser).user;
  protected readonly groupState = signal<GroupridesState | null>(null);
  /** Local time of the shared start, from the server's countdown (so clocks need not agree). */
  private readonly groupStartAt = signal<number | null>(null);
  private readonly now = signal(Date.now());
  protected readonly countdown = computed(() => {
    const at = this.groupStartAt();
    return at === null ? null : Math.max(0, Math.ceil((at - this.now()) / 1000));
  });
  /** Before the shared start, nobody's ride starts: not by Start, not by pedalling. */
  protected readonly waitingForGroup = computed(() => !!this.group() && !this.groupOver() && !this.elapsed() && !this.finished() && this.countdown() !== 0);
  private readonly groupOver = signal(false);
  protected readonly canStartGroup = computed(() => !!this.groupState()?.host && this.countdown() === null);

  /** Everyone else on the road: the ghost by the time you have ridden, friends where they are now. */
  protected readonly rivals = computed<Rival[]>(() => {
    const g = this.ghost();
    const me = this.me.value()?.id;
    const live = (this.groupState()?.riders ?? [])
      .filter((x) => x.id !== me)
      .map((x, i) => ({ id: x.id, name: x.live ? x.displayName : `${x.displayName} (dropped out)`, distance: x.distanceM, ghost: false, moving: x.live && this.running(), color: RIVAL_COLORS[i % RIVAL_COLORS.length] }));
    if (!g) return live;
    const end = g.track.at(-1)?.[0] ?? 0;
    return [{ id: g.id, name: `${g.riderName}'s ghost`, distance: ghostDistance(g.track, this.elapsed()), ghost: true, moving: this.running() && this.elapsed() < end, color: GHOST_COLOR }, ...live];
  });
  /** At the finish, against a ghost that finished too. */
  protected readonly ghostResult = computed(() => {
    const g = this.ghost();
    if (!g?.completed || !this.finished() || !g.track.length) return null;
    const diff = Math.round(this.elapsed() - g.track[g.track.length - 1][0]);
    if (diff === 0) return `Dead heat with ${g.riderName}'s ghost!`;
    return diff < 0 ? `You beat ${g.riderName}'s ghost by ${shortDuration(-diff)}!` : `${g.riderName}'s ghost was ${shortDuration(diff)} faster.`;
  });
  protected readonly sensors = inject(Sensors);
  protected readonly gears = GEARS;
  protected readonly profile = loadProfile();
  protected readonly place = signal<{ street: string; area: string } | null>(null);
  private placeAt = -Infinity;
  private placeBusy = false;

  protected readonly running = signal(false);
  protected readonly finished = signal(false);
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);
  /** The trainer's name while paired or reconnecting, else null: the power slider stands in. */
  protected readonly trainerName = computed(() => (this.sensors.state.trainer() === 'off' ? null : this.sensors.name.trainer()));

  protected readonly power = signal(0);
  /** 3-second smoothed power, what the rider reads. */
  private readonly power3s = signal(0);
  private readonly cadence = this.sensors.cadence;
  private readonly heartRate = this.sensors.heartRate;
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
  /** The ride second by second, for the TCX export; see Sample. */
  private samples: Sample[] = [];
  private samplesSavedAt = 0;
  /** The step being ridden: every Resume after a pause starts the next one. */
  protected readonly part = signal(1);
  /** Bumped when the samples change, so the steps list follows. */
  private readonly samplesVersion = signal(0);
  protected readonly steps = computed(() => {
    this.samplesVersion();
    return stepsOf(this.samples);
  });
  protected readonly km = km;
  private lastTick = performance.now();
  private restored = false;
  /** Distance moved on between physics ticks every frame, so the road glides instead of stepping. */
  protected readonly smoothDistance = signal(0);

  protected readonly index = computed(() => {
    const r = this.route.value();
    return r ? indexAt(r.points, this.distance()) : null;
  });
  private readonly grade = computed(() => {
    const r = this.route.value();
    const i = this.index();
    return r && i !== null ? gradeAt(r.points, i) : 0;
  });
  /** The measured cadence, or a steady 85 when nothing measures it; a paired sensor's 0 means coasting. */
  protected readonly legCadence = computed(() => (this.running() ? this.cadence() || (this.speed() > 0.5 && this.sensors.state.cadence() !== 'on' ? 85 : 0) : 0));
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

  /** While riding on a short screen the header and menu hide; a tap on the road shows them. */
  protected readonly showTop = signal(false);
  private readonly focus = computed(() => this.running() && !this.showTop());

  constructor() {
    keepAwake();
    const root = inject(DOCUMENT).documentElement;
    effect(() => {
      if (!this.trainerName()) return untracked(() => this.power.set(0)); // unpaired: the slider takes over from 0
      const p = this.sensors.power();
      this.power.set(p);
      // First pedal stroke starts a new ride; a paused one waits for Resume.
      if (p && !this.startedAt && !untracked(this.running) && !untracked(this.waitingForGroup)) this.running.set(true);
    });
    effect(() => {
      const lost = this.sensors.lost();
      if (lost) this.problem.set(LOST[lost]);
    });
    effect(() => root.toggleAttribute('data-focus', this.focus()));
    inject(DestroyRef).onDestroy(() => root.removeAttribute('data-focus'));
    const timer = setInterval(() => this.tick(), TICK_MS);
    const groupTimer = setInterval(() => this.shareGroupPosition(), 1000);
    const liveTimer = setInterval(() => this.shareLive(), LIVE_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(liveTimer));
    inject(DestroyRef).onDestroy(() => clearInterval(groupTimer));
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
      this.persistSamples();
      this.sensors.setGrade(0); // devices stay paired for the next ride; leave the trainer flat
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
    this.record(r.points, d);

    this.sensors.setGrade(Math.round(trainerGrade(this.grade(), this.gear()) * 10) / 10);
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

  /** Keeps one sample a second, tagged with the part being ridden. */
  private record(points: Point[], d: number): void {
    const t = Math.floor(Date.now() / 1000);
    if (this.samples.at(-1)?.[0] === t) return;
    const p = positionAt(points, d);
    const part = this.part();
    const round = (v: number, n: number) => Math.round(v * 10 ** n) / 10 ** n;
    this.samples.push([t, round(p.lat, 6), round(p.lon, 6), round(p.ele, 1), round(d, 1), Math.round(this.power()), Math.round(this.cadence()), Math.round(this.heartRate()), part]);
    this.samplesVersion.update((v) => v + 1);
    if (Date.now() - this.samplesSavedAt > SAVE_SAMPLES_MS) this.persistSamples();
  }

  private persistSamples(): void {
    if (this.saving()) return;
    this.samplesSavedAt = Date.now();
    saveSamples(this.samples);
  }

  /** Picks the ride up where it was left, paused, if it was on this route. */
  private restore(routeId: string): void {
    this.restored = true;
    const ghostId = loadGhostChoice(routeId);
    if (ghostId) this.pickGhost(ghostId);
    const saved = loadRideInProgress();
    if (saved?.routeId !== routeId) return;
    this.distance.set(saved.distance);
    this.elapsed.set(saved.elapsed);
    this.climbed.set(saved.climbed);
    this.gear.set(saved.gear);
    this.finished.set(saved.finished);
    this.startedAt = new Date(saved.startedAt);
    this.sums = saved.sums;
    this.samples = loadSamples();
    this.part.set(this.samples.at(-1)?.[8] ?? 1);
    this.samplesVersion.update((v) => v + 1);
  }

  /** Resuming after a pause starts a new step. */
  protected toggleRun(): void {
    this.showTop.set(false);
    if (!this.running() && this.samples.at(-1)?.[8] === this.part()) this.part.update((p) => p + 1);
    this.running.set(!this.running());
  }

  /** Joins step n+1 into step n, the pause between them becoming part of the ride. */
  protected merge(n: number): void {
    mergeSteps(this.samples, n);
    if (this.part() > n) this.part.update((p) => p - 1);
    this.samplesVersion.update((v) => v + 1);
    this.persistSamples();
  }

  /** A step as the export sheet takes it, kept while the step is unchanged so an open sheet keeps its state. */
  protected stepExport(name: string, s: Step): StepExport {
    const key = `${s.start}:${s.end}`;
    let e = this.exports.get(s.n);
    if (!e || e.key !== key) {
      e = { key, value: { name: `${name} (step ${s.n})`, label: `Step ${s.n}`, samples: stepSamples(this.samples, s.n), distanceM: s.distanceM } };
      this.exports.set(s.n, e);
    }
    return e.value;
  }
  private readonly exports = new Map<number, { key: string; value: StepExport }>();

  protected readonly duration = shortDuration;

  private groupBusy = false;

  /** Once a second: tell the group where you are, hear where they are, and start together. */
  private shareGroupPosition(): void {
    this.now.set(Date.now());
    if (this.group() && this.countdown() === 0 && !this.startedAt && !this.running() && !this.finished()) this.running.set(true);
    const id = this.group();
    if (!id || this.groupBusy || this.groupOver()) return;
    this.groupBusy = true;
    this.groupApi.postPosition(id, { distanceM: this.distance() }).subscribe({
      next: (st) => {
        this.groupBusy = false;
        this.groupState.set(st);
        this.groupStartAt.set(st.startsInS === undefined ? null : Date.now() + st.startsInS * 1000);
      },
      error: (e: { status?: number }) => {
        this.groupBusy = false;
        if (e.status !== 404) return; // a dropped request: the next second tries again
        this.groupOver.set(true);
        this.groupState.set(null);
        this.groupStartAt.set(null);
        this.problem.set('This group ride is over. You can still ride on your own.');
      },
    });
  }

  private liveBusy = false;

  /** Shares the ride with the rider's other devices, from its preparation to its end, and does what they ask. */
  private shareLive(): void {
    const r = this.route.value();
    if (!r || !this.restored || this.liveBusy || this.saving()) return;
    this.liveBusy = true;
    this.rides
      .shareLiveRide({
        screenId: SCREEN_ID,
        routeId: r.id,
        routeName: r.name,
        distanceM: this.distance(),
        elapsedS: this.elapsed(),
        speedMs: this.speed(),
        powerW: this.power3s(),
        cadenceRpm: this.cadence(),
        heartRateBpm: this.heartRate(),
        gear: this.gear(),
        trainer: this.trainerName() !== null,
        canStart: !this.waitingForGroup() || this.canStartGroup(),
        running: this.running(),
        finished: this.finished(),
      })
      .pipe(timeout(5000))
      .subscribe({
        next: ({ actions }) => {
          this.liveBusy = false;
          for (const a of actions) this.obey(a, r.id);
        },
        error: () => (this.liveBusy = false), // a dropped request: the next one tries again
      });
  }

  /** A button pressed on a following device; one that no longer applies (paused twice, say) does nothing. */
  private obey(action: string, routeId: string): void {
    if (action === 'easier') this.shift(-1);
    else if (action === 'harder') this.shift(1);
    else if (action === 'end') {
      if (!this.running() && this.elapsed() >= 1) void this.end(routeId, true);
    } else if (action === 'resume' && this.waitingForGroup()) {
      if (this.canStartGroup()) this.startGroup();
    } else if (!this.finished() && action === (this.running() ? 'pause' : 'resume')) this.toggleRun();
  }

  protected startGroup(): void {
    const id = this.group();
    if (id) this.groupApi.startGroupRide(id).subscribe({ next: () => this.shareGroupPosition(), error: () => this.problem.set('The group ride could not be started. Try again.') });
  }

  protected readonly dev = isDevMode();
  private readonly locale = inject(LOCALE_ID);
  private readonly options = viewChild<ElementRef<HTMLDialogElement>>('options');

  protected openOptions(): void {
    this.options()?.nativeElement.showModal();
  }

  /** "Nobody" first, then the rides to race. */
  protected readonly ghostChoices = computed(() => [
    { id: '', label: 'Nobody', detail: '' },
    ...(this.ghosts.value() ?? []).map((g) => ({
      id: g.id,
      label: `${g.riderName} · ${formatDate(g.startedAt, 'd MMM y', this.locale)}`,
      detail: `${shortDuration(g.durationS)}${g.completed ? '' : ', unfinished'}`,
    })),
  ]);

  /** Who you race and ride with, under the start title. */
  protected readonly setup = computed(() => {
    const parts = [];
    const g = this.ghost();
    if (g) parts.push(`Racing ${g.riderName}'s ghost`);
    const n = (this.groupState()?.riders.length ?? 1) - 1;
    if (this.group()) parts.push(n > 0 ? `with ${n} friend${n > 1 ? 's' : ''}` : 'waiting for friends');
    return parts.join(' · ');
  });

  /** The countdown's number, then Go for a moment once everyone starts. */
  protected readonly go = computed(() => {
    const c = this.countdown();
    if (c) return c;
    return c === 0 && this.elapsed() < 1.5 ? 'Go' : null;
  });

  protected readonly showMap = signal(localStorage.getItem('ride-map') === 'on');
  protected toggleMap(): void {
    this.showMap.update((v) => !v);
    localStorage.setItem('ride-map', this.showMap() ? 'on' : 'off');
  }
  protected readonly mapDots = computed(() => {
    const r = this.route.value();
    if (!r) return [];
    const at = (d: number) => positionAt(r.points, d);
    return [
      ...this.rivals().map((x) => ({ ...at(x.distance), color: x.color, r: 3.5 })),
      { ...at(this.smoothDistance()), color: 'var(--color-go)', r: 5 },
    ];
  });

  protected readonly friendQuery = signal('');
  protected readonly shownFriends = computed(() => {
    const q = this.friendQuery().trim().toLowerCase();
    return (this.friends.value() ?? []).filter((f) => f.displayName.toLowerCase().includes(q));
  });

  /** Friends to invite before the start, when not in a group ride yet. */
  private readonly friendsApi = inject(FriendsService);
  protected readonly friends = rxResource({
    params: () => (this.group() ? undefined : true),
    stream: () => this.friendsApi.listFriends().pipe(map((l) => l.filter((f) => f.status === 'friend'))),
  });
  protected readonly invited = signal(new Set<string>());
  protected readonly inviting = signal(false);

  protected toggleInvite(id: string): void {
    this.invited.update((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  /** Turns this screen into the group ride's lobby; you host it. */
  protected invite(routeId: string): void {
    this.inviting.set(true);
    this.groupApi.createGroupRide({ routeId, friendIds: [...this.invited()] }).subscribe({
      next: (g) => {
        this.inviting.set(false);
        this.invited.set(new Set());
        void this.router.navigate([], { queryParams: { group: g.id }, replaceUrl: true });
      },
      error: () => {
        this.inviting.set(false);
        this.problem.set('Your friends could not be invited. Try again.');
      },
    });
  }

  protected pickGhost(id: string): void {
    this.ghost.set(null);
    const routeId = this.route.value()?.id;
    if (routeId) saveGhostChoice(routeId, id);
    if (!id) return;
    this.rides.getGhost(id).subscribe({
      next: (g) => this.ghost.set(g),
      error: () => this.problem.set('That ride could not be loaded to race.'),
    });
  }

  protected persist(): void {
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

  /** confirmed: the rider already said yes, on the following device. */
  protected async end(routeId: string, confirmed = false): Promise<void> {
    if (this.saving()) return;
    if (!confirmed && !this.finished() && !(await ask('End this ride and save it? You can then send it to Strava or download it.', 'End and save', 'Keep riding'))) return;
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
        samples: this.samples,
      })
      .subscribe({
        next: (ride) => {
          // The route's planned speed follows the latest ride.
          saveRouteSpeed(routeId, Math.round(ride.avgSpeedKmh * 10) / 10);
          saveRideInProgress(null);
          this.router.navigate(['/rides'], { queryParams: { export: ride.id } });
        },
        error: () => {
          this.saving.set(false);
          this.problem.set('The ride could not be saved. Check the connection and press End ride again.');
        },
      });
  }
}
