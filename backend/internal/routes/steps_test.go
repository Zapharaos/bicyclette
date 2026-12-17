package routes

import "testing"

func TestSteps(t *testing.T) {
	s := Samples{}
	for _, smp := range twoParts {
		s = append(s, append([]float64(nil), smp...))
	}
	steps := s.steps()
	if len(steps) != 2 || steps[0].DistanceM != 20 || steps[0].MovingS != 3 || steps[1].PauseBeforeS != 86398 || steps[1].N != 2 {
		t.Fatalf("steps = %+v", steps)
	}
	s.merge(1)
	if got := s.steps(); len(got) != 1 || got[0].MovingS != 5 || s.parts() != 1 {
		t.Fatalf("merged = %+v", got)
	}
	if len(Samples{}.steps()) != 0 {
		t.Error("no samples, no steps")
	}
}
