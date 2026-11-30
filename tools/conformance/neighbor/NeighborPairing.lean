import Lean

/- Hypergolic's experimental foreground pairing policy. NAP-NEIGHBOR revision
   7b81774ae8d0ab5c8dc66778d5fe0aae3b4005c3 leaves the proximity transport up
   to the runtime. "verify" represents successful validation of the authenticated
   channel and comparison transcript. "identify" represents a verified signed peer identity. This oracle does not model the radio or
   cryptography. Each run describes one channel; a fresh channel gets a fresh gate. -/
open Lean

inductive Phase where
  | idle | discovered | comparing | localOnly | remoteOnly | bothApproved | paired | closed
  deriving DecidableEq

inductive Action where
  | discover | verify | local | remote | identify | close
  deriving DecidableEq, Repr

def step (s : Phase) (a : Action) : Phase :=
  match s, a with
  | _, .close => .closed
  | .idle, .discover => .discovered
  | .discovered, .verify => .comparing
  | .comparing, .local => .localOnly
  | .comparing, .remote => .remoteOnly
  | .localOnly, .remote | .remoteOnly, .local => .bothApproved
  | .bothApproved, .identify => .paired
  | _, _ => s

def canSend (s : Phase) : Bool := s == .paired

def hasPassed : Phase → Action → Bool
  | .comparing, .verify => true
  | .localOnly, .verify | .localOnly, .local => true
  | .remoteOnly, .verify | .remoteOnly, .remote => true
  | .bothApproved, .verify | .bothApproved, .local | .bothApproved, .remote => true
  | .paired, .verify | .paired, .local | .paired, .remote | .paired, .identify => true
  | _, _ => false

private theorem step_evidence (s : Phase) (a mark : Action)
    (h : hasPassed (step s a) mark = true) : hasPassed s mark = true ∨ a = mark := by
  revert h; cases s <;> cases a <;> cases mark <;> decide

private theorem trace_evidence (s : Phase) (actions : List Action) (mark : Action)
    (h : hasPassed (actions.foldl step s) mark = true) :
    hasPassed s mark = true ∨ mark ∈ actions := by
  induction actions generalizing s with
  | nil => exact Or.inl h
  | cons a rest ih =>
    rcases ih (step s a) h with previous | later
    · rcases step_evidence s a mark previous with initial | same
      · exact Or.inl initial
      · exact Or.inr (List.mem_cons.mpr (Or.inl same.symm))
    · exact Or.inr (List.mem_cons.mpr (Or.inr later))

theorem private_send_requires_paired_peer_identity (actions : List Action)
    (h : canSend (actions.foldl step .idle) = true) :
    .verify ∈ actions ∧ .local ∈ actions ∧ .remote ∈ actions ∧ .identify ∈ actions := by
  have paired : actions.foldl step .idle = .paired := by simpa [canSend] using h
  have evidence (a : Action) (p : hasPassed .paired a = true) : a ∈ actions := by
    exact (trace_evidence .idle actions a (paired ▸ p)).resolve_left (by cases a <;> decide)
  exact ⟨evidence .verify rfl, evidence .local rfl, evidence .remote rfl, evidence .identify rfl⟩

private theorem closed_is_terminal (rest : List Action) : rest.foldl step .closed = .closed := by
  induction rest with
  | nil => rfl
  | cons a rest ih => cases a <;> exact ih

theorem private_send_impossible_after_close (s : Phase) (rest : List Action) :
    canSend (rest.foldl step (step s .close)) = false := by
  have closed : step s .close = .closed := by cases s <;> rfl
  rw [closed, closed_is_terminal]
  rfl

def trace (s : Phase) : List Action → List Json
  | [] => []
  | a :: rest =>
    let next := step s a
    let label := (reprStr a).splitOn "." |>.getLast!
    Json.mkObj [("action", label), ("changed", toJson (next != s)),
                ("canSend", toJson (canSend next))] :: trace next rest

def main : IO Unit := IO.println <| (toJson (([
  [.identify, .local, .verify, .discover, .local, .remote, .verify, .local, .identify, .local, .remote, .remote, .identify, .identify, .close, .identify, .verify, .remote, .local],
  [.discover, .verify, .remote, .remote, .identify, .local, .identify, .close, .discover, .verify, .local, .remote, .identify],
  [.discover, .verify, .remote, .close, .local, .remote, .close],
  [.discover, .close, .verify, .local, .remote]
] : List (List Action)).map (trace .idle))).pretty
