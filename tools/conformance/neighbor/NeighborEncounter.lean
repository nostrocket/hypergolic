import Lean

/- QR and NFC carry the same invitation. The transport handshake establishes a
   peer identity first. A successful claim issues an ordinary invitation; joining
   that neighborhood remains an explicit decision on the receiving phone. -/
namespace NeighborEncounter
open Lean

structure Grant where
  issued : Bool
  spent : Bool
  expiry : Nat

def redeem (g : Grant) (now : Nat) (bound exact : Bool) : Bool × Grant :=
  if g.issued && !g.spent && now < g.expiry && bound && exact then
    (true, { g with spent := true })
  else (false, g)

theorem no_replay (g : Grant) (now later : Nat) (bound exact : Bool)
    (h : (redeem g now bound exact).1 = true) :
    (redeem (redeem g now bound exact).2 later true true).1 = false := by
  unfold redeem at *
  split at h <;> simp_all

theorem no_expired_claim (g : Grant) (now : Nat) (bound exact : Bool)
    (h : g.expiry ≤ now) : (redeem g now bound exact).1 = false := by
  simp [redeem, Nat.not_lt.mpr h]

theorem wrong_peer (g : Grant) (now : Nat) (exact : Bool) :
    (redeem g now false exact).1 = false := by simp [redeem]

def admitted (issued consent : Bool) := issued && consent

theorem decline_does_not_join (issued : Bool) : admitted issued false = false := by simp [admitted]

def bits := [false, true]
def vector (issued bound exact fresh consent : Bool) : Json :=
  let g : Grant := ⟨issued,false,2⟩
  let result := redeem g (if fresh then 1 else 2) bound exact
  Json.mkObj [("issued", toJson issued), ("bound", toJson bound), ("exact", toJson exact),
    ("fresh", toJson fresh), ("consent", toJson consent), ("redeem", toJson result.1),
    ("joined", toJson (admitted result.1 consent))]

def cases : List Json := bits.flatMap fun i => bits.flatMap fun b => bits.flatMap fun e =>
  bits.flatMap fun f => bits.map (vector i b e f)

end NeighborEncounter

def main : IO Unit := IO.println (Lean.toJson NeighborEncounter.cases).compress
