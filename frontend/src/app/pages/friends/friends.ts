import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { finalize, Observable } from 'rxjs';

import { FriendsFriend, FriendsService, GroupRidesService } from '@core/api';
import { CurrentUser } from '@core/auth/current-user';
import { ask } from '@core/ui/confirm';
import { Avatar } from './avatar';
import { Pending } from './pending';

@Component({
  selector: 'app-friends',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar],
  template: `
    <main class="page">
      <h1 class="page-title">Friends</h1>
      <p class="page-lede">Share your friend code; once they accept, you see each other's rides and routes.</p>

      <section class="mt-6 rounded-2xl border border-line bg-surface p-4 sm:mt-8 sm:p-6" aria-labelledby="code-title">
        <h2 id="code-title" class="font-semibold">Your friend code</h2>
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <code class="min-w-0 truncate rounded-lg bg-raised px-3 py-2 text-sm">{{ code() }}</code>
          <button type="button" class="btn-quiet" (click)="copyLink()">{{ copied() ? 'Link copied' : 'Copy invite link' }}</button>
        </div>
        <form class="mt-5 flex flex-wrap items-end gap-2" (submit)="$event.preventDefault(); send()">
          <label class="flex min-w-0 flex-1 flex-col text-sm text-ink-muted">
            A friend's code
            <input class="mt-1 min-h-11 rounded-xl border border-line bg-raised px-3 text-ink focus:border-go focus:outline-none" [value]="draft()" (input)="draft.set($any($event.target).value.trim())" autocomplete="off" />
          </label>
          <button type="submit" class="btn-go disabled:opacity-60" [disabled]="!draft() || busy()">Send request</button>
        </form>
        @if (message(); as m) {
          <p class="mt-3 text-sm" role="status">{{ m }}</p>
        }
      </section>

      @if (invites.value()?.length) {
        <section class="mt-6 sm:mt-8">
          <h2 class="section-title">Group rides</h2>
          <ul class="mt-3 divide-y divide-line rounded-2xl border border-line bg-surface">
            @for (g of invites.value(); track g.id) {
              <li class="flex flex-wrap items-center gap-3 px-4 py-3">
                <app-avatar [url]="g.hostAvatarUrl" [name]="g.hostName" />
                <span class="min-w-0 flex-1">
                  @if (g.host) {
                    Your group ride on <span class="font-medium">{{ g.routeName }}</span>
                  } @else if (g.joined) {
                    Riding <span class="font-medium">{{ g.routeName }}</span> with <span class="font-medium">{{ g.hostName }}</span>
                  } @else {
                    <span class="font-medium">{{ g.hostName }}</span> asks you to ride <span class="font-medium">{{ g.routeName }}</span> together
                  }
                </span>
                <!-- Joined already: back into the ride, after a closed tab or a lost connection. -->
                <div class="flex gap-2 max-sm:w-full">
                  <button type="button" class="btn-go justify-center max-sm:flex-1" [disabled]="busy()" (click)="join(g.id)">{{ g.joined ? 'Rejoin' : 'Join' }}</button>
                  @if (!g.joined) {
                    <button type="button" class="btn-quiet justify-center max-sm:flex-1" [disabled]="busy()" (click)="act(groupApi.declineGroupRide(g.id))">Decline</button>
                  }
                </div>
              </li>
            }
          </ul>
        </section>
      }

      @if (friends.error()) {
        <p class="mt-6 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">
          Your friends could not be loaded.
          <button type="button" class="underline" (click)="friends.reload()">Retry</button>
        </p>
      }
      @for (group of groups(); track group.title) {
        @if (group.list.length) {
          <section class="mt-6 sm:mt-8">
            <h2 class="section-title">{{ group.title }}</h2>
            <ul class="mt-3 divide-y divide-line rounded-2xl border border-line bg-surface">
              @for (f of group.list; track f.id) {
                <li class="flex flex-wrap items-center gap-3 px-4 py-3">
                  <app-avatar [url]="f.avatarUrl" [name]="f.displayName" />
                  <span class="min-w-0 flex-1 truncate font-medium">{{ f.displayName }}</span>
                  @switch (f.status) {
                    @case ('incoming') {
                      <div class="flex gap-2 max-sm:w-full">
                        <button type="button" class="btn-go justify-center max-sm:flex-1" [disabled]="busy()" (click)="act(api.acceptFriend(f.id))">Accept</button>
                        <button type="button" class="btn-quiet justify-center max-sm:flex-1" [disabled]="busy()" (click)="act(api.removeFriend(f.id))">Decline</button>
                      </div>
                    }
                    @case ('outgoing') {
                      <button type="button" class="btn-quiet" [disabled]="busy()" (click)="act(api.removeFriend(f.id))">Cancel</button>
                    }
                    @default {
                      <button type="button" class="btn-quiet" [disabled]="busy()" (click)="unfriend(f)">Unfriend</button>
                    }
                  }
                </li>
              }
            </ul>
          </section>
        }
      }
      @if (friends.value()?.length === 0) {
        <p class="empty text-ink-muted">No friends yet. Send your invite link to someone you ride with.</p>
      }
    </main>
  `,
})
export class Friends {
  protected readonly api = inject(FriendsService);
  private readonly pending = inject(Pending);
  private readonly user = inject(CurrentUser).user;
  /** ?add= from an invite link prefills the code. */
  readonly add = input<string>();

  protected readonly friends = rxResource({ stream: () => this.api.listFriends() });
  protected readonly groupApi = inject(GroupRidesService);
  private readonly router = inject(Router);
  protected readonly invites = rxResource({ stream: () => this.groupApi.listInvites() });
  protected readonly code = computed(() => this.user.value()?.id ?? '…');
  protected readonly draft = linkedSignal(() => this.add() ?? '');
  protected readonly busy = signal(false);
  protected readonly copied = signal(false);
  protected readonly message = signal<string | null>(null);

  protected readonly groups = computed(() => {
    const list = this.friends.value() ?? [];
    return [
      { title: 'Requests for you', list: list.filter((f) => f.status === 'incoming') },
      { title: 'Friends', list: list.filter((f) => f.status === 'friend') },
      { title: 'Waiting for them', list: list.filter((f) => f.status === 'outgoing') },
    ];
  });

  protected copyLink(): void {
    void navigator.clipboard.writeText(`${location.origin}/friends?add=${this.code()}`).then(() => this.copied.set(true));
  }

  protected send(): void {
    this.message.set(null);
    this.act(this.api.requestFriend({ code: this.draft() }), () => {
      this.draft.set('');
      this.message.set('Request sent.');
    });
  }

  protected async unfriend(f: FriendsFriend): Promise<void> {
    if (await ask(`Unfriend ${f.displayName}? You stop seeing each other's rides and routes.`, 'Unfriend', 'Cancel', true)) this.act(this.api.removeFriend(f.id));
  }

  /** Joining copies the host's route for you if needed, then opens the ride on it. */
  protected join(id: string): void {
    this.busy.set(true);
    this.groupApi.joinGroupRide(id).subscribe({
      next: (j) => {
        this.pending.counts.reload();
        void this.router.navigate(['/ride', j.routeId], { queryParams: { group: j.id } });
      },
      error: () => {
        this.busy.set(false);
        this.message.set('That group ride is over or no longer open to you.');
        this.invites.reload();
      },
    });
  }

  protected act(call: Observable<unknown>, done?: () => void): void {
    this.busy.set(true);
    call.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: () => {
        done?.();
        this.friends.reload();
        this.invites.reload();
        this.pending.counts.reload();
      },
      error: (e: HttpErrorResponse) =>
        this.message.set(e.status === 404 ? 'No rider has that code.' : e.status === 400 ? 'That is your own code.' : 'Something went wrong. Try again.'),
    });
  }
}
