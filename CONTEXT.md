# House

House is a terminal document browser whose navigation language separates filesystem-backed file
navigation from the visual region that presents navigation choices.

## Language

**File Navigator**:
A filesystem-backed navigation capability that keeps a selectable file collection synchronized with
a directory and presents it through a Sidebar.
_Avoid_: File list, Sidebar

**Sidebar**:
A visual navigation region that renders an already-prepared collection and its current selection.
_Avoid_: File Navigator, filesystem browser

**Browse Order**:
The ordering applied to a File Navigator's collection when no search query is active.
_Avoid_: Search ranking

**Search Ranking**:
The relevance-first ordering applied to files that match an active query.
_Avoid_: Browse order, filesystem sort

**File Order Strategy**:
A named policy that determines Browse Order without changing Search Ranking.
_Avoid_: Search ranker

**Discovery Root**:
The directory House walks from, and the location where a new file is created.
_Avoid_: vault, target dir, root dir

**Discovery Scope**:
The root and recursion boundary that determine which filesystem entries may belong to a File
Navigator.
_Avoid_: Search scope

**Discovery Policy**:
Caller-supplied rules that determine which files and directories may belong to a Discovery Scope.
_Avoid_: Browse order, search filter

**File Identity**:
The normalized absolute path used to retain selection and metadata for one discovered file.
_Avoid_: Display path, inode

**Search Strategy**:
A replaceable policy that matches and ranks files for an active query.
_Avoid_: File Order Strategy

**Open file**:
The explicit command that commits the selected File Identity for focused reading. It may hide the
Sidebar according to the `autoHideSidebar` Option; selection changes only update the Reader preview.
_Avoid_: Select file, preview file

**Single-file mode**:
How house runs after `house open <file>`: only the Reader, showing that one file, with no **Sidebar** and no **File Navigator**, so nothing is scanned. The actions that need a Sidebar or act on other files are not there. Chosen at launch.
_Avoid_: File mode, reader mode, file-target mode

**Folder mode**:
How house runs with no command, after `house open <folder>`, and after `house open <file> --sidebar`: the **Sidebar** and the Reader, over a **Discovery Root**. Chosen at launch.
_Avoid_: Browser mode, sidebar mode

**Open command**:
`house open <file|folder>`. With a file, it starts **Single-file mode** on that file; with a file and `--sidebar`, **Folder mode** with that file as the **Initial Selection**; with a folder, **Folder mode** over it. It is not **Open file**: it doesn't hide the **Sidebar** or move focus.
_Avoid_: Open file (for the command line)

**Initial Selection**:
The file the **File Navigator** selects at launch once its scan lists it, even when other files rank ahead of it; set only by the **Open command** with `--sidebar`.

**New file**:
The command that prompts for a name, creates an empty markdown file at the Discovery Root, waits for File Navigator membership, selects it, and opens it in the same editor as `E` (`$VISUAL`, `$EDITOR`, or an installed fallback).
_Avoid_: New note

**Rename**:
The command that changes only the basename of the selected file, keeping its parent directory unchanged.
_Avoid_: Move, relocate, retitle

**Move to trash**:
The command that asks for a confirmation, then moves one file, the Action Target, to the system trash. It never deletes a file.
_Avoid_: Delete, remove

**Action Target**:
The specific file captured when a destructive or identity-changing prompt opens, used for the rest of that action instead of the live selection.
_Avoid_: Current selection, focused row

**Option**:
A typed catalog entry whose initial value is resolved from CLI, env, file, or default and then held in a runtime session.
_Avoid_: Setting, config key (when meaning the live typed value), preference

**Notice**:
A short message in the footer that clears itself after a default display time. Every Notice has a kind: Success Notice, Error Notice or Info Notice. One Notice shows at a time; a new one replaces it, except one the user didn't cause (the update nudge, a change to the Reader File on disk), which waits for the one showing.
_Avoid_: Toast, status message, flash, footer notice, footer message

**Reader File**:
The file whose text the Reader shows. It is the selected file, except while a file that left the list outside house is kept in the Reader until the user moves on.
_Avoid_: Open file (that is the **Open file** command; `house open` is the **Open command**), current file

**Success Notice**:
A Notice saying that an action finished, e.g. `created notes.md` or `opened in vim · set $EDITOR to choose your editor`.
_Avoid_: Confirmation (reserved for the dialog that asks before **Move to trash**), toast

**Error Notice**:
A Notice saying that an action failed: what failed and, where it isn't obvious, what the user can do, e.g. `$EDITOR "vimm" not found`.
_Avoid_: Error toast, alert, warning (the footer's `!` scan warning is a separate surface)

**Info Notice**:
A Notice reporting a state change rather than the end of an action, e.g. `theme: vesper` or the update-available nudge.
_Avoid_: Toast, hint (footer hints are keymap hints)

## Relationships

- A **File Navigator** presents its current file collection through one **Sidebar**.
- A **Sidebar** does not discover or watch files.
- **Search Ranking** takes precedence over **Browse Order** while a query is active.
- A **File Order Strategy** determines **Browse Order** and may be replaced without changing the
  selected file.
- A **Discovery Scope** is bounded by one **Discovery Root**.
- A **Discovery Scope** strictly limits discovered membership; the native watcher may observe a
  broader root as long as out-of-scope events cannot populate the collection.
- A **Discovery Policy** applies consistently to initial discovery and live synchronization.
- Renaming a file replaces one **File Identity** with another; it is not an identity-preserving update.
- A **Search Strategy** determines **Search Ranking** independently of the active **File Order
  Strategy**.
- **Open file** acts on the selected **File Identity**; navigation may change that selection without
  invoking **Open file**.
- **Single-file mode** has a **Reader File** but no **File Navigator**, **Sidebar**, **Discovery Root** or **Browse Order**; **New file**, **Rename** and **Move to trash** belong to **Folder mode**.
- In **Folder mode**, the **Open command** may widen the **Discovery Policy** for the session so the **Initial Selection** is listed, never add it to the **Sidebar** another way.
- **New file** creates an empty markdown file at the **Discovery Root**; the **File Navigator** admits it as a
  **File Identity** before it can be selected and opened in the editor.
- **Rename** replaces one **File Identity** with another in the same parent directory; it is not a **Move**.
- An **Action Target** is captured when **Rename** or the **Move to trash** confirmation opens; submit operates on that target, not on whatever the live selection has become.
- Every asynchronous user action (open in editor, **New file**, **Rename**, **Move to trash**, copy, serve) ends with a
  **Success Notice** or an **Error Notice**. Changing an **Option** such as the theme shows an
  **Info Notice**.
- All **Notices** share one display time; only the update-available **Info Notice** and the **Notice** about a change to the **Reader File** on disk stay longer.
- The Reader shows only the **Reader File**'s content; news about that file on disk is a **Notice**, never a line in the Reader.
- Errors inside an open prompt stay in the prompt's status line, not in a **Notice**: a **Notice**
  closes floating overlays.

## Example dialogue

> **Dev:** "Should the **Sidebar** rescan the directory after a file is created?"
> **Domain expert:** "No. The **File Navigator** synchronizes the collection; the **Sidebar** only presents it."

> **Dev:** "Should a recently modified weak match precede an exact filename match?"
> **Domain expert:** "No. **Search Ranking** is relevance-first; recency belongs to **Browse Order**."

> **Dev:** "If the user moves the Sidebar while the Rename prompt is open, which file gets renamed?"
> **Domain expert:** "The **Action Target** captured when the prompt opened — not the live selection."

> **Dev:** "The copy finished. Do we show a confirmation?"
> **Domain expert:** "We show a **Success Notice**. 'Confirmation' means the dialog that asks before a destructive action."

## Flagged ambiguities

- “FileNavigator” previously named the presentation-only pane; resolved: **File Navigator** means the
  filesystem-backed capability, while **Sidebar** means its presentation surface.
- “vault” / “target dir” / “root dir” were used for the directory House opens on; resolved: that
  directory is the **Discovery Root**.
- “New note” was used for creating a markdown file there; resolved: the action is **New file**.
- “Rename” was used loosely for path changes; resolved: **Rename** is basename-only; changing parent path is **Move** (out of scope).
- “Current selection” was conflated with the file an open prompt will act on; resolved: that frozen file is the **Action Target**.
- “File-target mode” named the old split between a file view and the Browser; resolved: there is one Browser, in **Single-file mode** or **Folder mode**.
- “Footer notice”, “toast” and “status message” were used for the footer's self-clearing messages; resolved: each is a
  **Notice** of one kind (**Success**, **Error** or **Info**). “Confirmation” stays reserved for the dialog that asks
  before **Move to trash**.
