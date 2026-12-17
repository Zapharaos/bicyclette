import { inject } from '@angular/core';
import { CanMatchFn, Router } from '@angular/router';

import { Session } from './session';

/** Lets signed-in riders into the app; everyone else goes to the login page. */
export const signedIn: CanMatchFn = () => inject(Session).signedIn() || inject(Router).parseUrl('/login');

/** Keeps signed-in riders off the login page. */
export const signedOut: CanMatchFn = () => !inject(Session).signedIn() || inject(Router).parseUrl('/ride');
