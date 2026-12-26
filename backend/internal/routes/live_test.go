package routes

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestLiveRide(t *testing.T) {
	s, now := NewStore(nil), time.Now()
	ann, bob := uuid.New(), uuid.New()
	in := LiveRideInput{ScreenID: "pc", Rivals: []LiveRival{}, RouteID: uuid.New(), DistanceM: 1200, SpeedMs: 8, Running: true}

	s.shareLive(ann, in, now)
	if v, ok := s.liveRide(ann, now.Add(2*time.Second)); !ok || v.DistanceM != 1200 || v.AgeS != 2 {
		t.Fatalf("ann's ride = %+v, %v", v, ok)
	}
	if _, ok := s.liveRide(bob, now); ok {
		t.Fatal("bob sees ann's ride")
	}
	if _, ok := s.liveRide(ann, now.Add(liveStaleAfter+time.Second)); ok {
		t.Fatal("a ride nobody shares any more is still live")
	}
	s.shareLive(ann, in, now)
	s.endLive(ann)
	if _, ok := s.liveRide(ann, now); ok {
		t.Fatal("a saved ride is still live")
	}

	if s.commandLive(ann, "pause", now) {
		t.Fatal("a command for a ride that is over")
	}
	s.shareLive(ann, in, now)
	s.commandLive(ann, "harder", now)
	s.commandLive(ann, "pause", now)
	if s.commandLive(bob, "pause", now) {
		t.Fatal("bob has no ride to control")
	}
	if got := s.shareLive(ann, in, now); !slices.Equal(got, []string{"harder", "pause"}) {
		t.Fatalf("actions = %v", got)
	}
	if got := s.shareLive(ann, in, now); len(got) != 0 {
		t.Fatalf("actions handed over twice: %v", got)
	}
	s.commandLive(ann, "resume", now)
	if got := s.shareLive(ann, in, now.Add(time.Minute)); len(got) != 0 {
		t.Fatalf("an old action comes back: %v", got)
	}

	// Two screens with a route open: the first holds the ride, unless the other rides or has the trainer.
	pc, phone := in, in
	pc.Running, phone.Running, phone.ScreenID = false, false, "phone"
	holder := func() string { v, _ := s.liveRide(ann, now); return v.ScreenID }
	s.endLive(ann)
	s.shareLive(ann, phone, now)
	s.commandLive(ann, "resume", now)
	if got := s.shareLive(ann, pc, now); holder() != "phone" || len(got) != 0 {
		t.Fatalf("a second screen took the ride or its actions: %v", got)
	}
	pc.Trainer = true
	if got := s.shareLive(ann, pc, now); holder() != "pc" || len(got) != 0 {
		t.Fatalf("the trainer's screen did not take the ride, or took actions meant for the other: %v", got)
	}
	phone.Running = true
	if s.shareLive(ann, phone, now); holder() != "pc" {
		t.Fatal("the phone took the ride from the trainer's screen")
	}
	if s.shareLive(ann, phone, now.Add(liveHeldFor+time.Second)); holder() != "phone" {
		t.Fatal("a screen that is gone still holds the ride")
	}

	bad := in
	bad.SpeedMs = -1
	far := in
	far.Rivals = []LiveRival{{ID: "g", Distance: -1}}
	if far.valid() {
		t.Fatal("a rival off the road")
	}
	if !in.valid() || bad.valid() || (LiveRideInput{}).valid() {
		t.Fatal("validation")
	}
}
