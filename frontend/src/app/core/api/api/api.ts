export * from './auth.service';
import { AuthService } from './auth.service';
export * from './health.service';
import { HealthService } from './health.service';
export * from './user.service';
import { UserService } from './user.service';
export const APIS = [AuthService, HealthService, UserService];
