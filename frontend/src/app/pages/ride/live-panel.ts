import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { LucideChevronDown, LucideChevronUp } from '@lucide/angular';

import { BANDS, bandOf, km, percent } from '../routes/route-data';
import { clock, GEARS, HR_ZONES, NEUTRAL_GEAR, POWER_ZONES, trainerGrade, zoneOf } from './ride-physics';

/** A ride right now, in SI units; ftp and maxHr are the rider's. */
export interface LiveNumbers {
  total: number;
  grade: number;
  running: boolean;
  power: number;
  heartRate: number;
  cadence: number;
  speed: number;
  gear: number;
  distance: number;
  elapsed: number;
  climbed: number;
  ftp: number;
  maxHr: number;
}

/** The numbers as the panel prints them. */
export function hudOf(n: LiveNumbers) {
  const p = n.running ? n.power : 0;
  const total = n.total || 1;
  return {
    power: Math.round(p),
    powerPct: Math.round((p / n.ftp) * 100),
    pz: zoneOf(POWER_ZONES, p, n.ftp),
    hr: Math.round(n.heartRate),
    hrPct: Math.round((n.heartRate / n.maxHr) * 100),
    hz: zoneOf(HR_ZONES, n.heartRate, n.maxHr),
    cadence: Math.round(n.cadence),
    speed: (n.running ? n.speed * 3.6 : 0).toFixed(1),
    avg: (n.elapsed > 0 ? (n.distance / n.elapsed) * 3.6 : 0).toFixed(1),
    grade: percent(n.grade),
    gradeColor: BANDS[bandOf(n.grade)].color,
    trainerGrade: n.gear === NEUTRAL_GEAR ? null : percent(trainerGrade(n.grade, n.gear)),
    time: clock(n.elapsed),
    done: km(n.distance),
    total: km(total),
    left: km(Math.max(0, total - n.distance)),
    climbed: Math.round(n.climbed),
    progress: Math.min(100, (n.distance / total) * 100),
  };
}

/** The live numbers and the gears, the same on the riding screen and on the one following it. */
@Component({
  selector: 'app-live-panel',
  imports: [LucideChevronDown, LucideChevronUp],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col overflow-clip rounded-2xl border border-line bg-surface short:min-h-0 short:overflow-y-auto', role: 'region', 'aria-label': 'Live numbers' },
  template: `
    @let h = hud();
    <!-- On a phone, power and the slope side by side: the two that change how you ride. -->
    <div class="phone:grid phone:grid-cols-[1fr_auto]">
    <div class="relative px-4 pt-3 pb-3">
      <div class="absolute inset-0 opacity-15 transition-colors duration-700" [style.background]="'linear-gradient(135deg, ' + h.pz.color + ', transparent 70%)'"></div>
      <p class="relative flex items-center justify-between text-base text-ink-muted short:text-sm">
        Power
        <span class="rounded-full px-2.5 py-0.5 text-xs font-semibold text-ground" [style.background]="h.pz.color">Z{{ h.pz.n }}<span class="short:hidden low:hidden"> {{ h.pz.name }}</span></span>
      </p>
      <p class="relative font-display text-7xl leading-none max-sm:text-6xl font-semibold tabular-nums">{{ h.power }}<span class="ml-1 text-3xl text-ink-muted">W</span></p>
      <ol class="relative mt-3 flex gap-1 low:hidden" aria-hidden="true">
        @for (z of powerZones; track z.n) {
          <li class="h-1.5 flex-1 rounded-full transition-opacity" [style.background]="z.color" [style.opacity]="z.n === h.pz.n ? 1 : 0.18"></li>
        }
      </ol>
      <p class="relative mt-1 text-base text-ink-muted tabular-nums short:text-sm low:hidden">{{ h.powerPct }} % of FTP</p>
    </div>
    <div class="flex items-center gap-4 border-t border-line px-5 py-3 phone:min-w-32 phone:flex-col phone:items-stretch phone:justify-evenly phone:gap-1 phone:border-t-0 phone:border-l phone:px-4">
      <div class="flex-1 phone:flex-none">
        <p class="text-base text-ink-muted short:text-sm">Grade</p>
        <p class="font-display text-4xl font-semibold tabular-nums" [style.color]="h.gradeColor">{{ h.grade }}<span class="ml-1 text-2xl text-ink-muted">%</span></p>
      </div>
      <div class="text-right phone:text-left">
        <p class="text-base text-ink-muted short:text-sm">Time</p>
        <p class="font-display text-4xl font-semibold tabular-nums">{{ h.time }}</p>
      </div>
    </div>
    </div>

    <dl class="grid grid-cols-3 divide-x divide-line border-y border-line">
      <div class="px-4 py-3 max-sm:px-3 low:py-1.5">
        <dt class="flex items-center gap-1.5 text-base text-ink-muted short:text-sm">
          @if (h.hr) { <span class="size-2 rounded-full" [style.background]="h.hz.color"></span> }HR
        </dt>
        <dd class="font-display text-4xl font-semibold tabular-nums">{{ h.hr || '–' }}</dd>
        <dd class="text-sm text-ink-muted short:text-xs low:hidden">{{ h.hr ? 'Z' + h.hz.n + ' · ' + h.hrPct + ' %' : 'bpm' }}</dd>
      </div>
      <div class="px-4 py-3 max-sm:px-3 low:py-1.5">
        <dt class="text-base text-ink-muted short:text-sm">Cadence</dt>
        <dd class="font-display text-4xl font-semibold tabular-nums">{{ h.cadence || '–' }}</dd>
        <dd class="text-sm text-ink-muted short:text-xs low:hidden">rpm</dd>
      </div>
      <div class="px-4 py-3 max-sm:px-3 low:py-1.5">
        <dt class="text-base text-ink-muted short:text-sm">Speed</dt>
        <dd class="font-display text-4xl font-semibold tabular-nums">{{ h.speed }}</dd>
        <dd class="text-sm text-ink-muted short:text-xs low:hidden">km/h<span class="block max-sm:hidden short:hidden">avg {{ h.avg }}</span></dd>
      </div>
    </dl>

    <p class="flex justify-between gap-2 border-b border-line px-4 py-2 text-sm text-ink-muted tabular-nums low:hidden">
      <span><span class="font-semibold text-ink">{{ h.done }}</span> km done</span>
      <span><span class="font-semibold text-ink">{{ h.left }}</span> to go</span>
      <span>of <span class="font-semibold text-ink">{{ h.total }}</span> · ↗ {{ h.climbed }} m</span>
    </p>

    <!-- On a phone the gears stay in reach while the rest scrolls: above the menu, or at the foot of the panel on its side. -->
    <div class="sticky bottom-(--nav-h) mt-auto flex items-stretch gap-2 border-t border-line bg-surface p-3 max-sm:p-2 md:static md:border-t-0 short:sticky! short:bottom-0">
      <button type="button" class="shift" aria-label="Easier gear" [disabled]="disabled() || gear() <= 1" (click)="shift.emit(-1)">
        <svg lucideChevronDown class="size-7" aria-hidden="true"></svg>
      </button>
      <div class="flex-1 text-center">
        <p class="text-sm text-ink-muted short:text-xs">Gear <span class="hidden md:inline">· ↑ ↓</span></p>
        <p class="font-display text-4xl leading-none font-semibold tabular-nums" aria-live="polite">{{ gear() }}</p>
        <ol class="mx-auto mt-1.5 flex max-w-40 gap-0.5" aria-hidden="true">
          @for (g of gearSteps; track g) {
            <li class="h-1 flex-1 rounded-full" [class.bg-go]="g <= gear()" [class.bg-raised]="g > gear()"></li>
          }
        </ol>
        @if (h.trainerGrade !== null) { <p class="mt-1 text-sm text-ink-muted short:text-xs">trainer {{ h.trainerGrade }} %</p> }
      </div>
      <button type="button" class="shift" aria-label="Harder gear" [disabled]="disabled() || gear() >= gears" (click)="shift.emit(1)">
        <svg lucideChevronUp class="size-7" aria-hidden="true"></svg>
      </button>
    </div>
  `,
  styles: `
    /* A phone on its side: the live numbers fit beside the road without scrolling. */
    @media (max-height: 480px) {
      :host .text-7xl { font-size: 2.5rem; }
      :host .mt-3 { margin-top: 0.375rem; }
      :host .size-7 { width: 1.25rem; height: 1.25rem; }
      :host .text-4xl { font-size: 1.75rem; }
      :host .py-3 { padding-block: 0.375rem; }
      :host .pt-3 { padding-top: 0.5rem; }
      :host .p-3 { padding: 0.5rem; }
    }
    .shift {
      display: grid; place-items: center; width: 4.5rem; border-radius: 1rem; background: var(--color-raised);
      transition: background 0.15s, transform 0.08s;
    }
    .shift:hover:not(:disabled) { background: var(--color-line); }
    .shift:active:not(:disabled) { transform: scale(0.95); }
    .shift:disabled { opacity: 0.35; }
  `,
})
export class LivePanel {
  readonly hud = input.required<ReturnType<typeof hudOf>>();
  readonly gear = input.required<number>();
  readonly disabled = input(false);
  /** -1 or 1 gear. */
  readonly shift = output<number>();

  protected readonly gears = GEARS;
  protected readonly powerZones = POWER_ZONES;
  protected readonly gearSteps = Array.from({ length: GEARS }, (_, i) => i + 1);
}
