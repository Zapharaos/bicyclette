import { Routes } from '@angular/router';

import { Shell } from '@pages/shell/shell';

export const routes: Routes = [
  {
    path: '',
    component: Shell,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'ride' },
      { path: 'ride', title: 'Ride · Bicyclette', loadComponent: () => import('@pages/ride/ride').then((m) => m.Ride) },
      { path: 'routes', title: 'Routes · Bicyclette', loadComponent: () => import('@pages/routes/routes').then((m) => m.RoutesPage) },
      { path: 'settings', title: 'Settings · Bicyclette', loadComponent: () => import('@pages/settings/settings').then((m) => m.Settings) },
    ],
  },
  { path: '**', redirectTo: '' },
];
