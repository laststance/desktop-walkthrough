---------------------------- MODULE DwExplain ----------------------------
(***************************************************************************)
(* A model of how `dw explain` publishes an explainer page while other     *)
(* `dw explain` calls and the HUD's explainer panel run at the same time.  *)
(*                                                                         *)
(* Code it describes (paths from the repository's root):                   *)
(*   scripts/dw  cmd_explain      the page path (hold_lock .dw-lock 7,     *)
(*                                numbering, unique build_id,              *)
(*                                explain_build, record_page, release,     *)
(*                                the wait for (page, buildId) in          *)
(*                                rendered/<buildId>.json or               *)
(*                                rendered.json, own-file cleanup on exit) *)
(*                                and the --clear path                     *)
(*   scripts/dw  explain_build    pages/NNN.html with buildId in DW_DATA,  *)
(*                                index.json rewritten through jq and mv:  *)
(*                                pages gains N, .current is set           *)
(*   scripts/dw  record_page      the record's pages/ (lock 8, nested      *)
(*               record_clear     inside lock 7 on every explain path)     *)
(*   scripts/dw  hold_lock        flock on a descriptor: one holder        *)
(*   explainer/page.html          a loaded page posts                      *)
(*                                {type:'rendered', page: data.n,          *)
(*                                 buildId: data.buildId, ...}             *)
(*   hud/Explainer.swift          case "rendered": atomically writes       *)
(*                                rendered/<buildId>.json and              *)
(*                                rendered.json                            *)
(*                                                                         *)
(* One step of this model is one step the code takes without another       *)
(* process seeing a half-done state: each index.json and rendered report   *)
(* write is an atomic rename, and everything between hold_lock 7 and       *)
(* release_lock 7 is one critical section, while the panel still runs      *)
(* between its steps.                                                      *)
(*                                                                         *)
(* Left out, on purpose: explain_code_held and the code cache (lock 9):    *)
(* explain_code_clear's own comment says a read that ends after a clear    *)
(* may put its entry back, and that this is harmless; file-system failures *)
(* (a failing record_page leaves the page in the panel but not in the      *)
(* record and prints a retry, so RecordMatchesPanel is claimed only for    *)
(* runs where no file operation fails); the page's diagram errors (a       *)
(* confirmed page is exit 0 or 1). SKILL.md, Scope, has the full list.     *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
    Calls,      \* the dw explain calls that run at the same time
    Kind,       \* Kind[c] \in {"new", "rewrite", "clear"}: dw explain <md>,
                \*   dw explain <md> --page N, dw explain --clear
    NoCall,     \* a model value: nobody holds the lock
    Variant     \* "code": the code as it is; "unlock-early": a broken copy
                \*   that lets go of lock 7 right after taking the number;
                \*   "shared-rendered": the pre-#10 broken copy using one
                \*   shared rendered.json without buildId matching

VARIABLES
    lock7,          \* the call that holds $EXPLAIN/.dw-lock (fd 7), or NoCall
    pages,          \* the page numbers $EXPLAIN/index.json lists (.pages[].n)
    current,        \* .current of index.json: the page the panel shows
    record,         \* the page numbers in the record's pages/ folder
    rendered,       \* set of <<page, build>> files currently in $EXPLAIN/rendered/
    renderedLatest, \* <<page, build>> in $EXPLAIN/rendered.json, or <<0, 0>> when absent
    builds,         \* how many pages have been built: each build's unique id
    pageBuild,      \* pageBuild[p]: the id of the build page p was last written by
    loaded,         \* <<page, build>> the panel has loaded and not reported yet,
                    \*   or <<0, 0>>
    reported,       \* every <<page, build>> the panel has reported (history)
    pc,             \* each call's next step
    num,            \* the page number each call took
    shown,          \* the .current each call read when it took its number
    myBuild,        \* the build id of each call's page
    exitCode,       \* each call's exit status once it is done; -1 before
    lostAck,        \* the calls that said "did not confirm it rendered" although
                    \*   the panel had already reported their page by then
    staleAck        \* the calls that took a report of another version of
                    \*   their page as the confirmation of theirs

vars == <<lock7, pages, current, record, rendered, renderedLatest, builds, pageBuild,
          loaded, reported, pc, num, shown, myBuild, exitCode, lostAck, staleAck>>

MaxPages == Cardinality(Calls)
PageIds  == 1..MaxPages
Max(S)   == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x

TypeOK ==
    /\ lock7 \in Calls \cup {NoCall}
    /\ pages \subseteq PageIds /\ record \subseteq PageIds
    /\ current \in 0..MaxPages
    /\ rendered \subseteq (PageIds \X (1..MaxPages))
    /\ renderedLatest \in {<<0, 0>>} \cup (PageIds \X (1..MaxPages))
    /\ builds \in 0..MaxPages
    /\ pageBuild \in [PageIds -> 0..MaxPages]
    /\ exitCode \in [Calls -> {-1, 0, 1, 3}]

Init ==
    /\ lock7 = NoCall
    /\ pages = {} /\ current = 0 /\ record = {}
    /\ rendered = {} /\ renderedLatest = <<0, 0>>
    /\ builds = 0 /\ pageBuild = [p \in PageIds |-> 0]
    /\ loaded = <<0, 0>> /\ reported = {}
    /\ pc = [c \in Calls |-> "lock"]
    /\ num = [c \in Calls |-> 0] /\ shown = [c \in Calls |-> 0]
    /\ myBuild = [c \in Calls |-> 0]
    /\ exitCode = [c \in Calls |-> -1]
    /\ lostAck = {} /\ staleAck = {}

Goto(c, step) == pc' = [pc EXCEPT ![c] = step]
Finish(c, code) == /\ pc' = [pc EXCEPT ![c] = "done"]
                   /\ exitCode' = [exitCode EXCEPT ![c] = code]

NextAfterNumber ==
    IF Variant = "unlock-early" THEN "unlockEarly"
    ELSE IF Variant = "shared-rendered" THEN "rmRendered"
    ELSE "build"

VisibleReports ==
    IF Variant = "shared-rendered"
      THEN (IF renderedLatest # <<0, 0>> THEN {renderedLatest} ELSE {})
      ELSE rendered \cup (IF renderedLatest # <<0, 0>> THEN {renderedLatest} ELSE {})

Matches(c, r) ==
    IF Variant = "shared-rendered"
      THEN r[1] = num[c]
      ELSE (r[1] = num[c] /\ r[2] = myBuild[c])

(* hold_lock "$EXPLAIN/.dw-lock" 7 (cmd_explain, both paths) *)
TakeLock(c) ==
    /\ pc[c] = "lock" /\ lock7 = NoCall
    /\ lock7' = c
    /\ Goto(c, IF Kind[c] = "clear" THEN "clearRecord" ELSE "number")
    /\ UNCHANGED <<lostAck, staleAck, pages, current, record, rendered, renderedLatest, builds,
                   pageBuild, loaded, reported, num, shown, myBuild, exitCode>>

(* hold_lock gives up after DW_LOCK_WAIT: "being changed by another dw:
   nothing changed", exit 1 *)
LockBusy(c) ==
    /\ pc[c] = "lock" /\ lock7 # NoCall
    /\ Finish(c, 1)
    /\ UNCHANGED <<lostAck, staleAck, lock7, pages, current, record, rendered, renderedLatest,
                   builds, pageBuild, loaded, reported, num, shown, myBuild>>

(* n=$(jq .current); n = max(pages)+1 unless --replace; --page N takes N,
   and "there is no page N" dies (the lock ends with the process) *)
Number(c) ==
    /\ pc[c] = "number"
    /\ shown' = [shown EXCEPT ![c] = current]
    /\ IF Kind[c] = "new"
         THEN /\ num' = [num EXCEPT ![c] = Max(pages) + 1]
              /\ Goto(c, NextAfterNumber)
              /\ UNCHANGED <<lostAck, staleAck, lock7, exitCode>>
         ELSE IF pages = {}
           THEN /\ Finish(c, 1) /\ lock7' = NoCall /\ UNCHANGED num
           ELSE /\ \E p \in pages : num' = [num EXCEPT ![c] = p]
                /\ Goto(c, NextAfterNumber)
                /\ UNCHANGED <<lostAck, staleAck, lock7, exitCode>>
    /\ UNCHANGED <<lostAck, staleAck, pages, current, record, rendered, renderedLatest, builds,
                   pageBuild, loaded, reported, myBuild>>

(* The unlock-early mutant: release_lock 7 right after the number is taken *)
UnlockEarly(c) ==
    /\ pc[c] = "unlockEarly"
    /\ lock7' = NoCall
    /\ Goto(c, "build")
    /\ UNCHANGED <<lostAck, staleAck, pages, current, record, rendered, renderedLatest, builds,
                   pageBuild, loaded, reported, num, shown, myBuild, exitCode>>

(* The shared-rendered mutant (pre-#10): rm -f "$EXPLAIN/rendered.json" before explain_build *)
RmRendered(c) ==
    /\ pc[c] = "rmRendered"
    /\ renderedLatest' = <<0, 0>>
    /\ Goto(c, "build")
    /\ UNCHANGED <<lostAck, staleAck, lock7, pages, current, record, rendered, builds, pageBuild,
                   loaded, reported, num, shown, myBuild, exitCode>>

(* explain_build: unique buildId embedded in pages/NNN.html, then index.json through jq and mv:
   pages gains N and .current becomes N, or the shown page for --page *)
Build(c) ==
    /\ pc[c] = "build"
    /\ builds' = builds + 1
    /\ pageBuild' = [pageBuild EXCEPT ![num[c]] = builds + 1]
    /\ myBuild' = [myBuild EXCEPT ![c] = builds + 1]
    /\ pages' = pages \cup {num[c]}
    /\ current' = IF Kind[c] = "rewrite" /\ shown[c] # 0 THEN shown[c] ELSE num[c]
    /\ Goto(c, "record")
    /\ UNCHANGED <<lostAck, staleAck, lock7, record, rendered, renderedLatest, loaded, reported,
                   num, shown, exitCode>>

(* record_page "$n" ... (lock 8 inside lock 7) *)
Record(c) ==
    /\ pc[c] = "record"
    /\ record' = record \cup {num[c]}
    /\ Goto(c, IF Variant = "unlock-early" THEN "code" ELSE "unlock")
    /\ UNCHANGED <<lostAck, staleAck, lock7, pages, current, rendered, renderedLatest, builds,
                   pageBuild, loaded, reported, num, shown, myBuild, exitCode>>

(* release_lock 7 *)
Unlock(c) ==
    /\ pc[c] = "unlock"
    /\ lock7' = NoCall
    /\ Goto(c, "code")
    /\ UNCHANGED <<lostAck, staleAck, pages, current, record, rendered, renderedLatest, builds,
                   pageBuild, loaded, reported, num, shown, myBuild, exitCode>>

(* explain_code_held (time passes); a --page rewrite of a page the reader
   is not on returns 0 here: "the reader sees it when paging back", and its
   EXIT trap removes only its own per-build report file if present *)
CodeRead(c) ==
    /\ pc[c] = "code"
    /\ IF Kind[c] = "rewrite" /\ num[c] # shown[c]
         THEN /\ Finish(c, 0)
              /\ rendered' = rendered \ {<<num[c], myBuild[c]>>}
         ELSE /\ Goto(c, "wait")
              /\ UNCHANGED <<exitCode, rendered>>
    /\ UNCHANGED <<lostAck, staleAck, lock7, pages, current, record, renderedLatest, builds,
                   pageBuild, loaded, reported, num, shown, myBuild>>

(* The loop of 20 x 0.5 s: rendered/<buildId>.json (or rendered.json)
   matches (page == N, buildId == myBuild); removes its own per-build file *)
Confirmed(c) ==
    /\ pc[c] = "wait"
    /\ \E r \in VisibleReports :
         /\ Matches(c, r)
         /\ staleAck' = IF r[2] # myBuild[c] THEN staleAck \cup {c} ELSE staleAck
    /\ rendered' = rendered \ {<<num[c], myBuild[c]>>}
    /\ Finish(c, 0)
    /\ UNCHANGED <<lostAck, lock7, pages, current, record, renderedLatest, builds, pageBuild,
                   loaded, reported, num, shown, myBuild>>

(* After the loop it still is not: "page N written, but the panel did not
   confirm it rendered (HUD closed?)", exit 3. Ten seconds can run out at
   any moment relative to the other processes, so it may happen whenever
   no matching report is visible *)
TimedOut(c) ==
    /\ pc[c] = "wait"
    /\ ~\E r \in VisibleReports : Matches(c, r)
    /\ rendered' = rendered \ {<<num[c], myBuild[c]>>}
    /\ Finish(c, 3)
    /\ lostAck' = IF <<num[c], myBuild[c]>> \in reported THEN lostAck \cup {c} ELSE lostAck
    /\ UNCHANGED <<staleAck, lock7, pages, current, record, renderedLatest, builds, pageBuild,
                   loaded, reported, num, shown, myBuild>>

(* --clear: record_clear (lock 8) *)
ClearRecord(c) ==
    /\ pc[c] = "clearRecord"
    /\ record' = {}
    /\ Goto(c, "clearIndex")
    /\ UNCHANGED <<lostAck, staleAck, lock7, pages, current, rendered, renderedLatest, builds,
                   pageBuild, loaded, reported, num, shown, myBuild, exitCode>>

(* --clear: pages moved aside, the staged empty index renamed into place *)
ClearIndex(c) ==
    /\ pc[c] = "clearIndex"
    /\ pages' = {} /\ current' = 0
    /\ Goto(c, "clearRendered")
    /\ UNCHANGED <<lostAck, staleAck, lock7, record, rendered, renderedLatest, builds, pageBuild,
                   loaded, reported, num, shown, myBuild, exitCode>>

(* --clear: rm -f rendered.json (per-build files in rendered/ stay for
   in-flight waiters), explain_code_clear, release_lock 7 *)
ClearRendered(c) ==
    /\ pc[c] = "clearRendered"
    /\ renderedLatest' = <<0, 0>>
    /\ lock7' = NoCall
    /\ Finish(c, 0)
    /\ UNCHANGED <<lostAck, staleAck, pages, current, record, rendered, builds, pageBuild,
                   loaded, reported, num, shown, myBuild>>

(* The panel loads a listed page: the one index.json names as current after
   a change, or any other the reader pages to *)
PanelLoads ==
    /\ \E p \in pages : loaded' = <<p, pageBuild[p]>>
    /\ UNCHANGED <<lostAck, staleAck, lock7, pages, current, record, rendered, renderedLatest,
                   builds, pageBuild, reported, pc, num, shown, myBuild, exitCode>>

(* The loaded page posts {type:'rendered', page: data.n, buildId: data.buildId};
   Explainer.swift atomically writes rendered/<buildId>.json and rendered.json *)
PanelReports ==
    /\ loaded # <<0, 0>>
    /\ rendered' = IF Variant = "shared-rendered" THEN rendered ELSE rendered \cup {loaded}
    /\ renderedLatest' = loaded
    /\ reported' = reported \cup {loaded}
    /\ loaded' = <<0, 0>>
    /\ UNCHANGED <<lostAck, staleAck, lock7, pages, current, record, builds, pageBuild,
                   pc, num, shown, myBuild, exitCode>>

Next ==
    \/ \E c \in Calls :
         \/ TakeLock(c) \/ LockBusy(c) \/ Number(c) \/ UnlockEarly(c)
         \/ RmRendered(c) \/ Build(c) \/ Record(c) \/ Unlock(c)
         \/ CodeRead(c) \/ Confirmed(c) \/ TimedOut(c)
         \/ ClearRecord(c) \/ ClearIndex(c) \/ ClearRendered(c)
    \/ PanelLoads \/ PanelReports

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* The properties, each in one sentence *)

(* A new page never takes a number the panel already lists, so it never
   overwrites another page in the panel or the record. *)
NoNumberCollision ==
    \A c \in Calls : (pc[c] = "build" /\ Kind[c] = "new") => num[c] \notin pages

(* Whenever no dw explain is between hold_lock 7 and release_lock 7, the
   record holds exactly the pages the panel lists. *)
RecordMatchesPanel ==
    (lock7 = NoCall /\ \A c \in Calls : pc[c] \notin {"unlockEarly", "rmRendered", "build", "record"})
        => record = pages

(* dw explain says "the panel did not confirm it rendered" (exit 3) only
   when, by then, the panel has not reported this call's page. A panel that
   reports later than the wait is not a lost confirmation. *)
AckSound == lostAck = {}

(* When dw explain takes the panel's report as its page's confirmation (and
   prints that report's diagram errors), the report is of the version this
   call built, not of another version of the same page number. *)
AckFresh == staleAck = {}
=============================================================================
