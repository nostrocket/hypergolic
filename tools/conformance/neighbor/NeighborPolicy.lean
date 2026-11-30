import Lean

/- The pinned Neighbor draft defines six independent offer flags. Own content
   also needs the ordinary read permission. Share/Get are two independent
   choices for each neighborhood. The implementation replay exercises SQLite
   with authenticated peer input and original signed manifests. -/
namespace NeighborPolicy
open Lean

structure Offer where
  read : Bool
  write : Bool
  own : Bool

def readOwn (offer : Offer) : Bool := offer.read && offer.own

theorem own_requires_read (offer : Offer) (h : readOwn offer = true) : offer.read = true := by
  exact (Bool.and_eq_true_iff.mp h).1

theorem own_requires_opt_in (offer : Offer) (h : readOwn offer = true) : offer.own = true := by
  exact (Bool.and_eq_true_iff.mp h).2

inductive Direction where | share | get

def versionAllowed (share get : Bool) : Direction → Bool
  | .share => share
  | .get => get

theorem sharing_independent_of_get (s g g' : Bool) :
    versionAllowed s g .share = versionAllowed s g' .share := rfl
theorem getting_independent_of_share (s s' g : Bool) :
    versionAllowed s g .get = versionAllowed s' g .get := rfl

def bits := [false,true]
def vector (file r w o s g : Bool) : Json :=
  let offer : Offer := ⟨r,w,o⟩
  Json.mkObj [("file",toJson file),("r",toJson r),("w",toJson w),("o",toJson o),
    ("s",toJson s),("g",toJson g),("read",toJson offer.read),("write",toJson offer.write),
    ("own",toJson (readOwn offer)),("share",toJson (versionAllowed s g .share)),
    ("get",toJson (versionAllowed s g .get))]

def vectors : List Json :=
  bits.flatMap fun file => bits.flatMap fun r => bits.flatMap fun w =>
    bits.flatMap fun o => bits.flatMap fun s => bits.map (vector file r w o s)

end NeighborPolicy

def main : IO Unit := IO.println (Lean.toJson NeighborPolicy.vectors).compress
