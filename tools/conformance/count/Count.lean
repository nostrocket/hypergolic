import Lean

/- Decision oracle for NAP-COUNT 9353a0c6. NIP-45 permits an estimate to omit
   the approximate marker. Only an explicitly exact source can satisfy an
   exact request. Counts here describe the single selected source. -/
open Lean

inductive Accuracy where
  | exact | estimated | unspecified
deriving Repr, DecidableEq

inductive CountResult where
  | exact (count : Nat)
  | estimate (count : Nat)
  | exactUnavailable
deriving Repr, DecidableEq

def decideCount (allowEstimate : Bool) (accuracy : Accuracy) (count : Nat) : CountResult :=
  match accuracy with
  | .exact => .exact count
  | _ => if allowEstimate then .estimate count else .exactUnavailable

theorem no_estimate_when_exact_required (accuracy : Accuracy) (count value : Nat) :
    decideCount false accuracy count ≠ CountResult.estimate value := by
  cases accuracy <;> simp [decideCount]

theorem zero_is_success (allowEstimate : Bool) :
    decideCount allowEstimate .exact 0 = CountResult.exact 0 := rfl

theorem unspecified_is_unavailable (count : Nat) :
    decideCount false .unspecified count = CountResult.exactUnavailable := rfl

def oracleCase (allow : Bool) (accuracy : Accuracy) (count : Nat) : Json := Id.run do
  let marker : List (String × Json) := match accuracy with
    | .exact => [("approximate", false)]
    | .estimated => [("approximate", true)]
    | .unspecified => []
  let fields : List (String × Json) := match decideCount allow accuracy count with
    | .exact n => [("ok", true), ("count", toJson n)]
    | .estimate n => [("ok", true), ("count", toJson n), ("approximate", true)]
    | .exactUnavailable => [("ok", false), ("error", "exact-count-unavailable")]
  return Json.mkObj [("allow", allow), ("relay", Json.mkObj ([("count", toJson count)] ++ marker)),
    ("result", Json.mkObj fields)]

def main : IO Unit :=
  IO.println <| (toJson <| [false, true].flatMap fun allow =>
    [Accuracy.exact, .estimated, .unspecified].flatMap fun accuracy =>
      [0, 17].map (oracleCase allow accuracy)).pretty
