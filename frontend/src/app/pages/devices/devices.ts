import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { Devices } from '../ride/devices';
import { Sensors } from '../ride/trainer';

@Component({
  selector: 'app-devices-page',
  imports: [Devices],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      <h1 class="page-title">Devices</h1>
      @if (available) { <p class="page-lede">Pair your smart trainer, heart-rate strap and cadence sensor before you ride. They stay paired while Bicyclette is open, and reconnect by themselves if the signal drops.</p> }

      <section class="mt-8 rounded-2xl border border-line bg-surface px-4 py-1 sm:px-6" aria-label="Devices">
        <app-devices />
      </section>

      @if (available) { <p class="mt-4 max-w-[70ch] text-sm text-ink-muted">
        Bluetooth works in Chrome, Edge, Opera and other Chromium browsers on a computer or Android. It does not work in Firefox or Safari, nor in any browser
        on iPhone or iPad. After a reload, the browser asks you to pick each device again.
      </p> }
    </main>
  `,
})
export class DevicesPage {
  protected readonly available = inject(Sensors).available;
}
