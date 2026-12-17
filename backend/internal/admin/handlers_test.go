package admin

import "testing"

func TestHas(t *testing.T) {
	if !Has([]string{"*"}, "admin.users.list") {
		t.Fatal("* must grant everything")
	}
	if !Has([]string{"admin.users.list"}, "admin.users.list") || Has([]string{"admin.users.list"}, "admin.roles.update") {
		t.Fatal("exact permission match")
	}
	if Has(nil, "admin.users.list") {
		t.Fatal("no roles, no permission")
	}
}
