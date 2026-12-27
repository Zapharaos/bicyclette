import { ChangeDetectionStrategy, Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideBluetooth, LucideHeartPulse, LucideRefreshCw } from '@lucide/angular';

import { SensorKind, SensorState, Sensors } from './trainer';

const dot = (s: SensorState) => (s === 'on' ? 'bg-go' : s === 'connecting' ? 'animate-pulse bg-ink-muted' : 'border-2 border-line');

const FAILED: Record<SensorKind, string> = {
  trainer: 'The trainer could not be connected. Wake it up and try again.',
  hr: 'The heart-rate strap could not be connected. Wear it or turn on broadcasting, then try again.',
  cadence: 'The cadence sensor could not be connected. Turn the pedals to wake it up, then try again.',
};

/** Trainer, heart-rate and cadence rows: pair, see the status and a live reading to check it works. */
@Component({
  selector: 'app-devices',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!sensors.available) {
      <div class="py-3">
        <p class="font-semibold">No Bluetooth in this browser</p>
        <p class="mt-1 max-w-[60ch] text-ink-muted">Pair your devices and ride in Chrome or Edge, on a computer or Android (no browser on iPhone or iPad can). Signed in to the same account, you follow and control that ride from here.</p>
        <a routerLink="/ride/live" class="btn-go mt-4">Follow a ride</a>
      </div>
    } @else {
      <ul class="divide-y divide-line">
        @for (row of rows; track row.kind) {
          @let state = sensors.state[row.kind]();
          <li class="flex min-h-16 items-center gap-4 py-3">
            <span class="size-3 shrink-0 rounded-full" [class]="dot(state)" aria-hidden="true"></span>
            <div class="min-w-0 flex-1">
              <p class="font-semibold">{{ row.label }}</p>
              <p class="truncate text-sm text-ink-muted">
                @switch (state) {
                  @case ('on') { {{ sensors.name[row.kind]() }} }
                  @case ('connecting') { {{ sensors.name[row.kind]() ? 'Reconnecting to ' + sensors.name[row.kind]() + '…' : 'Connecting…' }} }
                  @default { Not connected }
                }
              </p>
            </div>
            @if (state === 'on') {
              <span class="font-display text-2xl font-semibold tabular-nums">{{ reading(row.kind) }}</span>
            } @else {
              <button type="button" class="btn-go" [disabled]="state === 'connecting'" (click)="connect(row.kind)">Connect</button>
            }
          </li>
        }
      </ul>
      @if (error()) {
        <p role="alert" class="mt-3 text-stop">{{ error() }}</p>
      }
    }
  `,
})
export class Devices {
  protected readonly sensors = inject(Sensors);
  protected readonly error = signal('');
  protected readonly dot = dot;
  protected readonly rows: { kind: SensorKind; label: string }[] = [
    { kind: 'trainer', label: 'Trainer' },
    { kind: 'hr', label: 'Heart rate' },
    { kind: 'cadence', label: 'Cadence' },
  ];

  protected async connect(kind: SensorKind): Promise<void> {
    this.error.set('');
    try {
      await this.sensors.connect(kind);
    } catch (e) {
      const { name, message } = e as Error;
      // Chrome uses NotFoundError both for a closed picker and for Bluetooth off or missing on the computer.
      if (name === 'NotFoundError' && /adapter/i.test(message)) {
        this.error.set('Bluetooth is off or missing on this device. Turn it on in your system settings and try again.');
        return;
      }
      if (name === 'NotFoundError') return; // the rider closed the picker
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        this.error.set('The browser blocks Bluetooth for this site. Click the icon left of the address, allow Bluetooth (or reset permissions), reload and try again.');
        return;
      }
      this.error.set(FAILED[kind]);
    }
  }

  protected reading(kind: SensorKind): string {
    const s = this.sensors;
    if (kind === 'hr') return `${s.heartRate() || '–'} bpm`;
    const rpm = `${Math.round(s.cadence()) || '–'} rpm`;
    if (kind === 'cadence') return rpm;
    return s.state.cadence() === 'on' ? `${s.power()} W` : `${s.power()} W · ${rpm}`;
  }
}

/** In-ride indicator: one light per device; a tap opens the Devices panel over the ride. */
@Component({
  selector: 'app-sensor-status',
  imports: [Devices, LucideBluetooth, LucideHeartPulse, LucideRefreshCw],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="inline-flex min-h-11 items-center gap-3 rounded-full border border-line px-3.5 text-ink-muted transition-colors hover:border-ink hover:text-ink" (click)="open()">
      @for (d of lights; track d.kind) {
        @let state = sensors.state[d.kind]();
        <span class="inline-flex items-center gap-1.5" [class.text-go]="state === 'on'">
          @if (d.kind === 'trainer') { <svg lucideBluetooth class="size-5" aria-hidden="true"></svg> } @else if (d.kind === 'hr') { <svg lucideHeartPulse class="size-5" aria-hidden="true"></svg> } @else { <svg lucideRefreshCw class="size-5" aria-hidden="true"></svg> }
          <span class="size-2 rounded-full" [class]="dot(state)" aria-hidden="true"></span>
          <span class="sr-only">{{ d.label }}: {{ state === 'on' ? 'connected' : state === 'connecting' ? 'connecting' : 'not connected' }}</span>
        </span>
      }
    </button>
    <dialog #panel class="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-6 text-ink backdrop:bg-black/60" closedby="any" aria-labelledby="devices-title">
      <div class="mb-2 flex items-center justify-between">
        <h2 id="devices-title" class="text-xl font-semibold">Devices</h2>
        <button type="button" class="min-h-11 px-3 text-ink-muted hover:text-ink" (click)="panel.close()">Close</button>
      </div>
      <app-devices />
    </dialog>
  `,
})
export class SensorStatus {
  protected readonly sensors = inject(Sensors);
  private readonly panel = viewChild.required<ElementRef<HTMLDialogElement>>('panel');
  protected readonly dot = dot;
  protected readonly lights = [
    { kind: 'trainer', label: 'Trainer' },
    { kind: 'hr', label: 'Heart rate' },
    { kind: 'cadence', label: 'Cadence' },
  ] as const;

  open(): void {
    this.panel().nativeElement.showModal();
  }
}
