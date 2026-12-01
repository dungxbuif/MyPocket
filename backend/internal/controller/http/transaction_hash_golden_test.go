package httpapi

import (
	"encoding/json"
	"testing"
)

// Receipts store a hash of the decoded input. A queued offline write from an
// older app must hash the same after new optional fields are added (design G3).
var transactionHashGolden = []struct {
	name, payload, want string
	create              bool
}{
	{"create minimal", `{"wallet_id":"w","category_id":"c","type":"expense","amount":100,"occurred_at":"2026-10-20T03:00:00Z"}`, "fc782f08cebb74d2acf5a0637ad7d81c5a35c7bf30e45e6d9fbda1b1e4ffc281", true},
	{"create full", `{"id":"11111111-1111-4111-8111-111111111111","wallet_id":"w","category_id":"c","jar_id":"j","type":"expense","amount":100,"occurred_at":"2026-10-20T03:00:00Z","note":"tea","included_in_reports":false,"travel_event_id":"t","auto_link_travel":false}`, "c56b92cada992e1ab378ee341c4be3de3138d26fb1a78afb87211ecc74621e91", true},
	{"update", `{"wallet_id":"w","category_id":"c","jar_id":null,"type":"income","amount":5,"occurred_at":"2026-10-20T03:00:00Z","note":null,"expected_version":3}`, "62d2fe4716935290e1c5996e37988ea8d61feba36af9d21e6ba051b41ae7cf5c", false},
}

func TestTransactionReceiptHashesStayStable(t *testing.T) {
	for _, tc := range transactionHashGolden {
		var got string
		if tc.create {
			var input transactionCreateInput
			if err := json.Unmarshal([]byte(tc.payload), &input); err != nil {
				t.Fatal(err)
			}
			got = hashMutationInput(input)
		} else {
			var input transactionInput
			if err := json.Unmarshal([]byte(tc.payload), &input); err != nil {
				t.Fatal(err)
			}
			got = hashMutationInput(input)
		}
		if got != tc.want {
			t.Errorf("%s: hash=%s want=%s", tc.name, got, tc.want)
		}
	}
}
