import Lean

/- Decide which directly authenticated endpoint opens the private application
   stream. The FIPS node supplies the direct peer view. The shell still checks
   the Neighbor handshake and both people's consent before admitting a napplet. -/
namespace FipsCarrier
inductive Role where | client | server deriving DecidableEq, Repr

def role (localId peerId : Nat) (direct : Bool) : Option Role :=
  if !direct then none else if localId < peerId then some .client
  else if peerId < localId then some .server else none

theorem noIndirect (a b : Nat) : role a b false = none := by simp [role]
theorem noSelf (a : Nat) (d : Bool) : role a a d = none := by cases d <;> simp [role]
theorem dual (a b : Nat) (h : a < b) :
    role a b true = some .client ∧ role b a true = some .server := by
  simp [role, h, Nat.not_lt.mpr (Nat.le_of_lt h)]

def label : Option Role → String
  | some .client => "client"
  | some .server => "server"
  | none => "none"
end FipsCarrier

def main : IO Unit := do
  for peer in [1,2,3] do
    for direct in [false,true] do
      IO.println s!"{peer} {direct} {FipsCarrier.label (FipsCarrier.role 2 peer direct)}"
