import { Routes } from '@angular/router';

import { signedIn, signedOut } from '@core/auth/auth.guard';
import { keepPausedRide } from '@pages/ride/paused-ride.guard';
import { Shell } from '@pages/shell/shell';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    title: 'Bicyclette · Ride real roads indoors',
    canMatch: [signedOut],
    loadComponent: () => import('@pages/landing/landing').then((m) => m.Landing),
  },
  {
    path: 'login',
    title: 'Sign in · Bicyclette',
    canMatch: [signedOut],
    loadComponent: () => import('@pages/login/login').then((m) => m.Login),
  },
  {
    path: 'auth/callback',
    title: 'Signing in · Bicyclette',
    loadComponent: () => import('@pages/auth-callback/auth-callback').then((m) => m.AuthCallback),
  },
  {
    path: 'change-password',
    title: 'Choose a password · Bicyclette',
    canMatch: [signedIn],
    loadComponent: () => import('@pages/change-password/change-password').then((m) => m.ChangePassword),
  },
  {
    path: '',
    component: Shell,
    canMatch: [signedIn],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'ride' },
      { path: 'ride', title: 'Ride · Bicyclette', loadComponent: () => import('@pages/ride/ride').then((m) => m.Ride) },
      { path: 'ride/live', title: 'Follow your ride · Bicyclette', loadComponent: () => import('@pages/ride/follow').then((m) => m.Follow) },
      { path: 'ride/:id', title: 'Riding · Bicyclette', canActivate: [keepPausedRide], loadComponent: () => import('@pages/ride/ride-session').then((m) => m.RideSession) },
      { path: 'rides', title: 'Activities · Bicyclette', loadComponent: () => import('@pages/rides/rides').then((m) => m.Rides) },
      { path: 'routes', title: 'Routes · Bicyclette', loadComponent: () => import('@pages/routes/routes').then((m) => m.RoutesPage) },
      { path: 'routes/:id', title: 'Route · Bicyclette', loadComponent: () => import('@pages/routes/route-detail').then((m) => m.RouteDetail) },
      { path: 'friends', title: 'Friends · Bicyclette', loadComponent: () => import('@pages/friends/friends').then((m) => m.Friends) },
      { path: 'devices', title: 'Devices · Bicyclette', loadComponent: () => import('@pages/devices/devices').then((m) => m.DevicesPage) },
      { path: 'settings', title: 'Settings · Bicyclette', loadComponent: () => import('@pages/settings/settings').then((m) => m.Settings) },
      { path: 'admin', title: 'Admin · Bicyclette', loadComponent: () => import('@pages/admin/admin').then((m) => m.Admin) },
    ],
  },
  { path: '**', redirectTo: '' },
];
