import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'app-routes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './routes.html',
})
export class RoutesPage {}
