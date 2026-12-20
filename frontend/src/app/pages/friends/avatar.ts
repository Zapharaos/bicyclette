import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** A rider's picture, or their initial when they have none. */
@Component({
  selector: 'app-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (url().startsWith('https://') || url().startsWith('data:image/')) {
      <img [src]="url()" alt="" class="size-10 rounded-full bg-raised object-cover" />
    } @else {
      <span class="grid size-10 place-items-center rounded-full bg-raised font-display text-xl font-semibold text-go" aria-hidden="true">{{ name().charAt(0) }}</span>
    }
  `,
})
export class Avatar {
  readonly url = input.required<string>();
  readonly name = input.required<string>();
}
