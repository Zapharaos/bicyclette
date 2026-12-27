import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Devices, SensorStatus } from './devices';
import { Sensors } from './trainer';

describe('Devices', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  function render(connect = () => Promise.resolve()) {
    const sensors = TestBed.inject(Sensors);
    Object.assign(sensors, { available: true, connect: vi.fn(connect) });
    const fixture = TestBed.createComponent(Devices);
    fixture.detectChanges();
    return { sensors, fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('pairs from a row and shows the live reading', async () => {
    const { sensors, fixture, el } = render();
    el.querySelectorAll('button')[1].click();
    expect(sensors.connect).toHaveBeenCalledWith('hr');
    sensors.state.hr.set('on');
    sensors.name.hr.set('HRM-Pro');
    sensors.heartRate.set(128);
    sensors.state.trainer.set('on');
    sensors.power.set(210);
    sensors.cadence.set(88);
    await fixture.whenStable();
    expect(el.textContent).toContain('HRM-Pro');
    expect(el.textContent).toContain('128 bpm');
    expect(el.textContent).toContain('210 W · 88 rpm');
    sensors.cadence.set(0);
    await fixture.whenStable();
    expect(el.textContent).toContain('210 W · – rpm');
    sensors.state.cadence.set('on');
    sensors.cadence.set(91);
    await fixture.whenStable();
    expect(el.textContent).toContain('91 rpm');
    expect(el.textContent).not.toContain('210 W ·');
  });

  it('stays quiet when the picker is closed, explains a real failure', async () => {
    const { sensors, fixture, el } = render(async () => {
      throw new DOMException('cancelled', 'NotFoundError');
    });
    el.querySelector('button')!.click();
    await fixture.whenStable();
    expect(el.querySelector('[role=alert]')).toBeNull();
    vi.mocked(sensors.connect).mockRejectedValueOnce(new Error('GATT failed'));
    el.querySelector('button')!.click();
    await fixture.whenStable();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Wake it up');
  });

  it('tells how to unblock Bluetooth when the site permission is blocked', async () => {
    const { fixture, el } = render(() => Promise.reject(new DOMException('Bluetooth permission has been blocked.', 'NotAllowedError')));
    el.querySelector('button')!.click();
    await fixture.whenStable();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('allow Bluetooth');
  });

  it('says to turn Bluetooth on when the computer has it off', async () => {
    const { fixture, el } = render(() => Promise.reject(new DOMException('Bluetooth adapter not available.', 'NotFoundError')));
    el.querySelector('button')!.click();
    await fixture.whenStable();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Turn it on');
  });

  it('points to Chrome or Edge when the browser has no Bluetooth', () => {
    Object.assign(TestBed.inject(Sensors), { available: false });
    const fixture = TestBed.createComponent(Devices);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a').getAttribute('href')).toBe('/ride/live');
    expect(fixture.nativeElement.textContent).toContain('Chrome or Edge');
  });

  it('shows each device state in the in-ride indicator', async () => {
    const sensors = TestBed.inject(Sensors);
    sensors.state.trainer.set('on');
    sensors.state.hr.set('connecting');
    const fixture = TestBed.createComponent(SensorStatus);
    await fixture.whenStable();
    const text = (fixture.nativeElement as HTMLElement).querySelector('button')!.textContent!;
    expect(text).toContain('Trainer: connected');
    expect(text).toContain('Heart rate: connecting');
    expect(text).toContain('Cadence: not connected');
  });
});
