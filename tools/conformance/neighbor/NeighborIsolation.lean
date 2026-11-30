import Lean

/- NAP-NEIGHBOR 7b81774a. A private address names a user, napplet, and exact
   carried neighborhood generation. Group and direct traffic have distinct scopes.
   The catalog replay substitutes its actual opaque addresses and signed events. -/
namespace NeighborIsolation
open Lean

structure App where
  account : Nat
  publisher : Nat
  napplet : Nat
  deriving DecidableEq, BEq

structure Target where
  generation : Nat
  peer : Option Nat
  deriving DecidableEq, BEq

structure Address where
  owner : App
  target : Target

def canResolve (caller : App) (address : Address) (carried : List Nat) : Prop :=
  caller = address.owner ∧ address.target.generation ∈ carried

instance (caller : App) (address : Address) (carried : List Nat) :
    Decidable (canResolve caller address carried) := by unfold canResolve; infer_instance

def visible (caller : App) (address : Address) (carried : List Nat) (stored : Target) : Prop :=
  canResolve caller address carried ∧ stored = address.target

instance (caller : App) (address : Address) (carried : List Nat) (stored : Target) :
    Decidable (visible caller address carried stored) := by unfold visible; infer_instance

theorem no_foreign_address (caller : App) (a : Address) (carried : List Nat)
    (different : caller ≠ a.owner) : ¬canResolve caller a carried :=
  fun h => different h.1

theorem leave_revokes (caller : App) (a : Address) (carried : List Nat)
    (left : a.target.generation ∉ carried) : ¬canResolve caller a carried :=
  fun h => left h.2

theorem exact_recipient (caller : App) (a : Address) (carried : List Nat) (stored : Target)
    (read : visible caller a carried stored) :
    stored.generation = a.target.generation ∧ stored.peer = a.target.peer := by
  rw [read.2]; exact ⟨rfl, rfl⟩

def origin : App := ⟨1,1,1⟩
def callers : List App := [origin, ⟨2,1,1⟩, ⟨1,2,1⟩, ⟨1,1,2⟩]
def targets : List Target := [⟨1,none⟩, ⟨1,some 1⟩, ⟨1,some 2⟩, ⟨2,none⟩]

def vector (c a s : Nat) (left : Bool) : Json :=
  let caller := callers[c]?.getD origin
  let address : Address := ⟨origin, targets[a]?.getD ⟨0,none⟩⟩
  let stored := targets[s]?.getD ⟨0,none⟩
  -- Leaving the second neighborhood leaves its old address stale after rejoining.
  let carried := if left then [1,3] else [1,2]
  Json.mkObj [("caller",toJson c),("address",toJson a),("stored",toJson s),
    ("left",toJson left),("resolve",toJson (decide (canResolve caller address carried))),
    ("visible",toJson (decide (visible caller address carried stored)))]

def vectors : List Json :=
  (List.range callers.length).flatMap fun c =>
    (List.range targets.length).flatMap fun a =>
      (List.range targets.length).flatMap fun s =>
        [false, true].map (vector c a s)

end NeighborIsolation

def main : IO Unit := IO.println (Lean.toJson NeighborIsolation.vectors).compress
