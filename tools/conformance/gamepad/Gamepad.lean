import Lean

/- Hypergolic's local oracle for the shell behavior of NAP-GAMEPAD draft
   0b28f77e3dfa0f07dd7c0f9d61a7090ee99f3a5e. Run with Lean 4.36.0. -/
open Lean

structure Button where
  value : Float
  pressed : Bool
  touched : Bool
deriving BEq, ToJson

structure Pad where
  index : Nat
  id : String
  mapping : String
  connected : Bool
  timestamp : Nat
  axes : List Int
  buttons : List Button
deriving BEq, ToJson

def Pad.neutral (p : Pad) : Pad :=
  { p with timestamp := 0, axes := p.axes.map fun _ => 0,
           buttons := p.buttons.map fun _ => ⟨0, false, false⟩ }

structure Session where
  subscribed : Bool := false
  ended : Bool := false
  focused : Bool := false
  visible : Bool := true
  failure : Option String := none
  pads : List (Option Pad) := [none, none]

def Session.snapshot (s : Session) : Json :=
  match s.failure with
  | some reason => Json.mkObj [("type", "gamepad.state"), ("available", false),
      ("reason", reason), ("focused", false), ("pads", Json.arr #[])]
  | none =>
    let active := s.focused && s.visible
    Json.mkObj [("type", "gamepad.state"), ("available", true), ("focused", active),
      ("pads", toJson (if active then s.pads else s.pads.map (Option.map Pad.neutral)))]

def delivery (old next : Session) (subscribe : Bool) : Option Json :=
  if next.ended || !next.subscribed then none
  else if subscribe || old.snapshot != next.snapshot then some next.snapshot else none

theorem ended_silent (old next : Session) (subscribe : Bool) (h : next.ended = true) :
    delivery old next subscribe = none := by simp [delivery, h]

theorem unsubscribed_silent (old next : Session) (subscribe : Bool) (h : next.subscribed = false) :
    delivery old next subscribe = none := by simp [delivery, h]

theorem focus_loss_hides_values (s : Session) (h : s.failure = none) :
    ({s with focused := false} : Session).snapshot =
    (Json.mkObj [("type", "gamepad.state"), ("available", true), ("focused", false),
      ("pads", toJson (s.pads.map (Option.map Pad.neutral)))]) := by simp [Session.snapshot, h]

theorem hidden_hides_values (s : Session) (h : s.failure = none) :
    ({s with visible := false} : Session).snapshot =
    (Json.mkObj [("type", "gamepad.state"), ("available", true), ("focused", false),
      ("pads", toJson (s.pads.map (Option.map Pad.neutral)))]) := by simp [Session.snapshot, h]

def pad : Pad := ⟨1, "Test controller", "standard", true, 42, [-1, 1], [⟨1, true, true⟩, ⟨0.25, false, true⟩]⟩

inductive Action where
  | subscribe | unsubscribe | focus | blur | connect | release | disconnect | block | endSession | hide | show | unavailable | malformed
  deriving Repr

def transition (s : Session) : Action → Session
  | .subscribe => {s with subscribed := true}
  | .unsubscribe => {s with subscribed := false}
  | .focus => {s with focused := true}
  | .blur => {s with focused := false}
  | .connect => {s with pads := [none, some pad], failure := none}
  | .release => {s with pads := [none, some {pad.neutral with timestamp := 43}]}
  | .disconnect => {s with pads := [none, none]}
  | .block => {s with failure := some "blocked"}
  | .hide => {s with visible := false}
  | .show => {s with visible := true}
  | .unavailable => {s with failure := some "unavailable"}
  | .malformed => s
  | .endSession => {s with ended := true}

def trace (s : Session) : List Action → List Json
  | [] => []
  | a :: rest =>
    let next := transition s a
    let name := (reprStr a).splitOn "." |>.getLast!
    let output := delivery s next (match a with | .subscribe => true | _ => false)
    Json.mkObj [("action", name), ("output", toJson output)] :: trace next rest

def main : IO Unit := IO.println <| (toJson <| trace {} [
  .focus, .connect, .subscribe, .subscribe, .malformed, .hide, .show, .blur, .release, .disconnect, .connect,
  .focus, .unsubscribe, .release, .subscribe, .block, .unavailable, .connect, .endSession, .disconnect]).pretty
