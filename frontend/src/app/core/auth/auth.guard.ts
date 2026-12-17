import { inject } from '@angular/core';
import { CanMatchFn, Router } from '@angular/router';

import { Session } from './session';

/** Lets signed-in riders into the app; everyone else goes to the login page. */
export const signedIn: CanMatchFn = () => inject(Session).signedIn() || inject(Router).parseUrl('/login');

/** Sends a session opened with the default password to choose a new one first. */
export const passwordChanged: CanMatchFn = () => !inject(Session).mustChangePassword() || inject(Router).parseUrl('/change-password');

/** Keeps signed-in riders off the login page. */
export const signedOut: CanMatchFn = () => !inject(Session).signedIn() || inject(Router).parseUrl('/ride');
