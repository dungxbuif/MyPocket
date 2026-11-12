package entity

import (
	"errors"
	"testing"
)

func TestValidateObligationAcceptsBorrowedAndLent(t *testing.T) {
	due, err := ParseCalendarDate("2026-12-31")
	if err != nil {
		t.Fatal(err)
	}
	for _, direction := range []ObligationDirection{ObligationBorrowed, ObligationLent} {
		row := Obligation{OwnerID: "owner", Direction: direction, PrincipalAmount: 1_000_000, Counterparty: "Nguyễn Văn A", DueOn: due}
		if err := row.Validate(); err != nil {
			t.Fatalf("direction %q rejected: %v", direction, err)
		}
	}
}

func TestValidateObligationRejectsInvalidFinancialFields(t *testing.T) {
	due, err := ParseCalendarDate("2026-12-31")
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name string
		row  Obligation
	}{
		{"missing owner", Obligation{Direction: ObligationBorrowed, PrincipalAmount: 1, Counterparty: "A", DueOn: due}},
		{"invalid direction", Obligation{OwnerID: "owner", Direction: "other", PrincipalAmount: 1, Counterparty: "A", DueOn: due}},
		{"zero principal", Obligation{OwnerID: "owner", Direction: ObligationBorrowed, Counterparty: "A", DueOn: due}},
		{"unsafe principal", Obligation{OwnerID: "owner", Direction: ObligationBorrowed, PrincipalAmount: MaxSafeMoneyAmount + 1, Counterparty: "A", DueOn: due}},
		{"missing counterparty", Obligation{OwnerID: "owner", Direction: ObligationBorrowed, PrincipalAmount: 1, DueOn: due}},
		{"missing due date", Obligation{OwnerID: "owner", Direction: ObligationBorrowed, PrincipalAmount: 1, Counterparty: "A"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if err := test.row.Validate(); !errors.Is(err, ErrObligationInvalid) {
				t.Fatalf("Validate() error = %v, want ErrObligationInvalid", err)
			}
		})
	}
}

func TestObligationSetRepaidDerivesRemainingAmount(t *testing.T) {
	row := Obligation{PrincipalAmount: 1_000_000}
	if err := row.SetRepaidAmount(400_000); err != nil {
		t.Fatal(err)
	}
	if row.RepaidAmount != 400_000 || row.RemainingAmount != 600_000 {
		t.Fatalf("totals = repaid %d remaining %d", row.RepaidAmount, row.RemainingAmount)
	}
	if err := row.SetRepaidAmount(1_000_001); !errors.Is(err, ErrObligationOverpaid) {
		t.Fatalf("overpayment error = %v", err)
	}
}
