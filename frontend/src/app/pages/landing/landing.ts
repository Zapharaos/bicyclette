import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

/** Public front page: what Bicyclette does, and the way in. */
@Component({
  selector: 'app-landing',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  templateUrl: './landing.html',
  styles: `
    .profile-line {
      stroke-dasharray: 1;
      stroke-dashoffset: 1;
      animation: draw 2.4s cubic-bezier(0.16, 1, 0.3, 1) 0.2s forwards;
    }
    .profile-fill {
      opacity: 0;
      animation: fade 1.2s ease-out 1.2s forwards;
    }
    @keyframes draw {
      to {
        stroke-dashoffset: 0;
      }
    }
    @keyframes fade {
      to {
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .profile-line,
      .profile-fill {
        animation: none;
        stroke-dashoffset: 0;
        opacity: 1;
      }
    }
  `,
})
export class Landing {
  /** One stylised climb, the brand's elevation profile drawn large. */
  readonly profile =
    'M0,250 L60,238 L120,244 L190,214 L250,222 L320,180 L370,190 L440,132 L490,146 L560,96 L610,110 L680,58 L730,72 L800,40 L860,92 L920,118 L1000,104';

  readonly steps = [
    { title: 'Connect', text: 'Pair your smart trainer over Bluetooth, and a heart-rate source such as a watch broadcasting HR.' },
    { title: 'Ride a real road', text: 'Import any route as GPX. The trainer follows its slope while you shift virtual gears.' },
    { title: 'Ride with friends', text: "Race the ghost of a friend's ride on the same road, or invite friends to ride it together, live." },
    { title: 'Send it to Strava', text: 'When you finish, the ride goes to Strava with power, cadence, heart rate and the route.' },
  ];
}
