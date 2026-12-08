// Rules of the code preview as plain functions: which link is a code link, what `dw` kept for it,
// when a preview shows and goes, which rows it opens on, how large it is and where it sits beside
// the explainer.
// Foundation only: scripts/hud-unit compiles this file without the rest of the HUD (hud-tests/unit).
import Foundation

// MARK: code links

/// Where the debugger-style values attached to a code link came from (issue 16, design decision 2).
enum CodeValueSource: String, Equatable {
    case run
    case test
    case example

    /// The label shown in the preview's note row above the code.
    var label: String {
        switch self {
        case .run: return "値：実行時の値"
        case .test: return "値：テストの値"
        case .example: return "値：例の値"
        }
    }
}

/// Limits the HUD holds a page's `codeLink` values to (issue 16, eng decision 2).
enum CodeValueLimits {
    /// Most `[row, text]` entries kept from one `codeLink` message.
    static let maxEntries = 500
    /// Most Unicode characters kept per value text (cut after 199 + "…" when longer).
    static let maxLength = 200
}

/// A link to a file on GitHub at a commit, a tag or a branch, as a page of the explainer writes it:
/// `https://github.com/<owner>/<repo>/blob/<ref>/<path>[?<query>][#L<a>[-L<b>]]`.
///
/// Why it exists: `dw` (scripts/dw, `explain_code`), the page (explainer/page.html) and the HUD read
/// the same form, and what the page says about a link is data: the HUD takes nothing from it but
/// these parts. Made by {@link parseCodeLink}; fixtures/code-links/links.tsv holds the form for all
/// three readers. `values` and `valueSource` are part of the link's identity so two links to the
/// same lines with different values open separate previews (issue 16, eng decision 3).
struct CodeLink: Equatable {
    /// Owner and repository, in lower case: GitHub compares both without case.
    let owner: String
    let repo: String
    /// A 40-hex commit, a tag, or a branch name without a slash.
    let ref: String
    /// The file's path in the repository, percent-decoded.
    let path: String
    /// The linked lines, 1-based; nil when the link names none.
    let lines: ClosedRange<Int>?
    /// Debugger-style values shown beside the file's rows: 1-based row → text (up to 200 chars). Empty when none.
    let values: [Int: String]
    /// Where `values` came from; nil when `values` is empty.
    let valueSource: CodeValueSource?

    init(owner: String, repo: String, ref: String, path: String, lines: ClosedRange<Int>?,
         values: [Int: String] = [:], valueSource: CodeValueSource? = nil) {
        self.owner = owner
        self.repo = repo
        self.ref = ref
        self.path = path
        self.lines = lines
        self.values = values
        self.valueSource = values.isEmpty ? nil : (valueSource ?? .example)
    }

    /// Return this link carrying validated debugger-style values and their source.
    func withValues(_ values: [Int: String], source: CodeValueSource?) -> CodeLink {
        CodeLink(owner: owner, repo: repo, ref: ref, path: path, lines: lines, values: values, valueSource: source)
    }

    /// The file's key in `explain/code/index.json`: `<owner>/<repo>@<ref>:<path>`.
    var key: String { "\(owner)/\(repo)@\(ref):\(path)" }

    /// The link rebuilt from its parts, for the browser: the only URL a preview opens.
    ///
    /// Why it exists: a page can run any script, so the text it hands over is never opened as it is.
    /// Whatever that text held, this is a file page on github.com, at the linked lines when it names some.
    var url: String {
        let encoded = path.utf8.split(separator: UInt8(ascii: "/"), omittingEmptySubsequences: false)
            .map { segment in segment.map(percentEncoded).joined() }
            .joined(separator: "/")
        var url = "https://github.com/\(owner)/\(repo)/blob/\(ref)/\(encoded)"
        if let lines {
            // "?plain=1": GitHub shows a file it would render (Markdown, a notebook) as source, where lines can be marked
            url += "?plain=1" + (lines.lowerBound == lines.upperBound ? "#L\(lines.lowerBound)" : "#L\(lines.lowerBound)-L\(lines.upperBound)")
        }
        return url
    }
}

/// One byte of a path as a URL holds it: letters, digits and `-._~` as they are, the rest as `%XX`.
private func percentEncoded(_ byte: UInt8) -> String {
    switch byte {
    case UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "0")...UInt8(ascii: "9"),
         UInt8(ascii: "-"), UInt8(ascii: "."), UInt8(ascii: "_"), UInt8(ascii: "~"):
        return String(UnicodeScalar(byte))
    default:
        return "%" + (byte < 16 ? "0" : "") + String(byte, radix: 16, uppercase: true)
    }
}

private func isLetterOrDigit(_ byte: UInt8) -> Bool {
    (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)
}

/// The value of a hex digit, or nil for any other byte.
private func hexValue(_ byte: UInt8) -> UInt8? {
    switch byte {
    case 48...57: return byte - 48
    case 65...70: return byte - 55
    case 97...102: return byte - 87
    default: return nil
    }
}

/// The lines a link's fragment names: `L12` is 12 to 12, `L10-L20` is 10 to 20 (swapped when the
/// second is smaller); a column (`L10C5`) is passed over.
///
/// @param fragment - The bytes after the link's `#`.
/// @returns The lines; nil for line 0, a number of more than 9 digits, or any other fragment.
private func codeLines(in fragment: ArraySlice<UInt8>) -> ClosedRange<Int>? {
    var rest = fragment
    // A run of digits: its value, 0 for more than 9 significant digits (leading zeroes do not count)
    func digits() -> Int? {
        let run = rest.prefix { $0 >= 48 && $0 <= 57 }
        guard !run.isEmpty else { return nil }
        rest = rest.dropFirst(run.count)
        let significant = run.drop { $0 == 48 }
        guard !significant.isEmpty, significant.count <= 9 else { return 0 }
        return significant.reduce(0) { $0 * 10 + Int($1 - 48) }
    }
    // "L<digits>" with an optional "C<digits>": the line
    func position() -> Int? {
        guard rest.first == UInt8(ascii: "L") else { return nil }
        rest = rest.dropFirst()
        guard let line = digits() else { return nil }
        if rest.first == UInt8(ascii: "C") {
            rest = rest.dropFirst()
            guard digits() != nil else { return nil }
        }
        return line
    }
    guard let first = position() else { return nil }
    var last = first
    if rest.first == UInt8(ascii: "-") {
        rest = rest.dropFirst()
        guard let second = position() else { return nil }
        last = second
    }
    guard rest.isEmpty, first > 0, last > 0 else { return nil }
    return min(first, last)...max(first, last)
}

/// Read a link as a code link, or refuse it.
///
/// The link is read as text, never by a URL parser: one would resolve `..` or refuse `[`. Refused
/// (nil): another host, `http:`, anything but `/blob/` (a pull request, a commit, a tree), an owner,
/// repository or ref outside its characters, a path whose escapes do not decode as UTF-8, and a path
/// with an empty, `.` or `..` segment or a control character. Called by {@link CodePreviews} for
/// every link the page reports.
///
/// @param href - The link's `href` attribute as the page wrote it.
/// @returns The link's parts, or nil when it is not a code link.
///
/// @example
/// ```swift
/// parseCodeLink("https://github.com/Acme/Shop/blob/v5.9.0/lib/Parser.php#L41-L58")
/// // owner "acme", repo "shop", ref "v5.9.0", path "lib/Parser.php", lines 41...58
/// parseCodeLink("https://github.com/acme/shop/pull/12") // nil
/// ```
func parseCodeLink(_ href: String) -> CodeLink? {
    let bytes = Array(href.utf8)
    let prefix = Array("https://github.com/".utf8)
    guard bytes.starts(with: prefix) else { return nil }
    var rest = bytes[prefix.count...]
    // The fragment starts at the first "#"; a query starts at the first "?" before it and is dropped
    var fragment: ArraySlice<UInt8>?
    if let hash = rest.firstIndex(of: UInt8(ascii: "#")) {
        fragment = rest[(hash + 1)...]
        rest = rest[..<hash]
    }
    if let question = rest.firstIndex(of: UInt8(ascii: "?")) { rest = rest[..<question] }

    let parts = rest.split(separator: UInt8(ascii: "/"), maxSplits: 4, omittingEmptySubsequences: false)
    guard parts.count == 5, parts[2].elementsEqual("blob".utf8) else { return nil }
    let owner = parts[0], repo = parts[1], ref = parts[3]
    guard let ownerStart = owner.first, isLetterOrDigit(ownerStart),
          owner.allSatisfy({ isLetterOrDigit($0) || $0 == UInt8(ascii: "-") }) else { return nil }
    guard !repo.isEmpty, !repo.elementsEqual(".".utf8), !repo.elementsEqual("..".utf8),
          repo.allSatisfy({ isLetterOrDigit($0) || $0 == UInt8(ascii: "_") || $0 == UInt8(ascii: ".") || $0 == UInt8(ascii: "-") })
    else { return nil }
    guard let refStart = ref.first, isLetterOrDigit(refStart),
          ref.allSatisfy({ isLetterOrDigit($0) || $0 == UInt8(ascii: ".") || $0 == UInt8(ascii: "_") || $0 == UInt8(ascii: "-") })
    else { return nil }

    // The path, percent-decoded first: an escaped ".." or "/" is judged as what it stands for
    var decoded: [UInt8] = []
    var index = parts[4].startIndex
    while index < parts[4].endIndex {
        let byte = parts[4][index]
        if byte == UInt8(ascii: "%") {
            guard index + 2 < parts[4].endIndex, let high = hexValue(parts[4][index + 1]), let low = hexValue(parts[4][index + 2]) else { return nil }
            decoded.append(high << 4 | low)
            index += 3
        } else {
            decoded.append(byte)
            index += 1
        }
    }
    // No control character: a path with a line break or a NUL byte names no file a page would link
    guard !decoded.isEmpty, !decoded.contains(where: { $0 < 32 || $0 == 127 }),
          let path = String(bytes: decoded, encoding: .utf8) else { return nil }
    for segment in decoded.split(separator: UInt8(ascii: "/"), omittingEmptySubsequences: false) {
        if segment.isEmpty || segment.elementsEqual(".".utf8) || segment.elementsEqual("..".utf8) { return nil }
    }

    func text(_ slice: ArraySlice<UInt8>) -> String { String(decoding: slice, as: UTF8.self) }
    return CodeLink(owner: text(owner).lowercased(), repo: text(repo).lowercased(), ref: text(ref), path: path,
                    lines: fragment.flatMap(codeLines(in:)))
}

/// What a preview's header says about the linked lines: "L289–307", "L12", or nothing.
///
/// @param lines - The linked lines; nil when the link names none.
/// @returns The text beside the path.
func codeLinesLabel(_ lines: ClosedRange<Int>?) -> String {
    guard let lines else { return "" }
    return lines.lowerBound == lines.upperBound ? "L\(lines.lowerBound)" : "L\(lines.lowerBound)–\(lines.upperBound)"
}

/// The furthest a number of a link's box may be from zero, in CSS pixels of the page's view.
///
/// A link's box is where the page draws the link in its view, so its numbers are a few thousand at
/// most. A million is far beyond any page, and far inside what is still a number once the zoom and
/// the web view's place on screen are worked in.
let codeLinkBoxLimit: CGFloat = 1_000_000

/// The box of a link as a page's message gives it, when a page can hold such a box.
///
/// Why it exists: a page of the explainer holds what its author wrote, scripts included, so what a
/// message says about a link is data. Four finite numbers are not yet a box: near the end of
/// CGFloat's range they become infinite once the zoom and the web view's place on screen are
/// worked in, the place computed for the preview is then not a number, and AppKit raises an
/// exception on a window frame that is none. Called by Explainer.screenRect before any arithmetic
/// on the numbers.
///
/// @param value - What the message holds under `rect`: `[left, top, width, height]` in CSS pixels of the page's view.
/// @returns The four numbers; nil unless the value is four numbers no further from zero than
///   {@link codeLinkBoxLimit}, with a width and a height that are not negative.
func codeLinkPageBox(_ value: Any?) -> [CGFloat]? {
    guard let numbers = value as? [NSNumber], numbers.count == 4 else { return nil }
    let box = numbers.map { CGFloat($0.doubleValue) }
    // A value that is not a number fails the comparison too
    guard box.allSatisfy({ abs($0) <= codeLinkBoxLimit }), box[2] >= 0, box[3] >= 0 else { return nil }
    return box
}

/// Cut `text` to at most `CodeValueLimits.maxLength` characters, ending with "…" when cut.
private func cutCodeValue(_ text: String) -> String {
    guard text.count > CodeValueLimits.maxLength else { return text }
    return String(text.prefix(CodeValueLimits.maxLength - 1)) + "…"
}

/// Read and validate debugger-style `values` and `source` from a page's `codeLink` message.
///
/// Why it exists: a page's script message is untrusted data (issue 16, eng decision 2). Invalid
/// pairs (wrong shape, row < 1, non-integer or boolean row, non-string or empty text) are dropped;
/// at most 500 entries are kept; each text is cut to 200 characters (199 + "…"); and an unknown or
/// missing `source` becomes `.example` (`値：例の値`) whenever at least one value is kept.
/// Called by {@link CodePreviews.linkChanged}.
///
/// @param values - What the message holds under `values`: `[[row, text], ...]`.
/// @param source - What the message holds under `source`: `"run"`, `"test"` or `"example"`.
/// @returns Validated row → text map and source (nil when no values were kept).
func parseCodeLinkValues(values rawValues: Any?, source rawSource: Any?) -> (values: [Int: String], source: CodeValueSource?) {
    guard let list = rawValues as? [Any] else { return ([:], nil) }
    var kept: [Int: String] = [:]
    var accepted = 0
    for item in list {
        guard accepted < CodeValueLimits.maxEntries else { break }
        guard let pair = item as? [Any], pair.count >= 2,
              let rowNum = pair[0] as? NSNumber,
              CFGetTypeID(rowNum) != CFBooleanGetTypeID(),
              let rawText = pair[1] as? String, !rawText.isEmpty else { continue }
        // Only whole positive line numbers fit a file's rows; Int(exactly:) rejects 2^63 without trapping
        guard let row = Int(exactly: rowNum.doubleValue), row >= 1 else { continue }
        accepted += 1
        if let existing = kept[row] {
            kept[row] = cutCodeValue("\(existing)  \(rawText)")
        } else {
            kept[row] = cutCodeValue(rawText)
        }
    }
    guard !kept.isEmpty else { return ([:], nil) }
    let source = (rawSource as? String).flatMap(CodeValueSource.init(rawValue:)) ?? .example
    return (kept, source)
}

/// The note row above a preview's code, and whether it is the values' source label or a past-end warning.
///
/// Why it exists: a preview with in-range values shows its source label in the note row (`値：…`),
/// adding one row to the panel's height; when linked lines lie past the file's end, that warning
/// stands instead and no values are drawn (issue 16, design decision 2). Called by
/// {@link CodePreviews.content}.
///
/// @param lines - The link's own lines; nil when it names none.
/// @param fileLines - The file's number of lines ({@link codeLineCount}).
/// @param values - The link's validated values.
/// @param source - The link's validated value source.
/// @returns `(text, isValues)` when a note row shows; nil when neither warning nor in-range values apply.
func codePreviewNote(lines: ClosedRange<Int>?, fileLines: Int, values: [Int: String], source: CodeValueSource?) -> (text: String, isValues: Bool)? {
    if let lines, lines.lowerBound > fileLines {
        return (CodePreviewNotice.pastEnd(fileLines: fileLines), false)
    }
    guard values.keys.contains(where: { $0 >= 1 && $0 <= fileLines }) else { return nil }
    return ((source ?? .example).label, true)
}

/// Rows the preview panel is tall enough for: the rows it opens on (or 2 for a notice), plus 1 when
/// a note row sits above the code (past-end warning or values source label).
func codePreviewTotalRows(open: ClosedRange<Int>, isNotice: Bool, hasNote: Bool) -> Int {
    (isNotice ? 2 : open.count) + (hasNote ? 1 : 0)
}

// MARK: what dw kept

/// What `explain/code/index.json` holds for a file.
enum CodeEntry: Equatable {
    /// The file was read: its name under `explain/code/files/`.
    case ok(file: String)
    /// It was not: `missing`, `not-a-file`, `too-large`, `empty`, `binary`, `not-utf8` or `unread`.
    case unreadable(status: String)
    /// The index has no entry for the file (or there is no index yet).
    case absent
}

/// Look a file up in the index `dw explain` keeps.
///
/// Why it exists: the index is a file anyone who can write the state folder can change, and its
/// `file` becomes a path the HUD reads. Only a name of four digits and `.txt` is taken, so nothing
/// outside `explain/code/files/` is ever read. Called by {@link CodePreviews} each time a preview
/// shows, and again while a preview waits for its entry.
///
/// @param key - The file's key ({@link CodeLink.key}).
/// @param index - The bytes of `index.json`; nil when the file is not there.
/// @returns The entry. An `ok` entry whose file name is not of that form is `unreadable("unread")`.
///
/// @example
/// ```swift
/// codeEntry(key: link.key, index: FileManager.default.contents(atPath: codeIndexPath))
/// ```
func codeEntry(key: String, index: Data?) -> CodeEntry {
    guard let index, let object = try? JSONSerialization.jsonObject(with: index) as? [String: Any],
          let files = object["files"] as? [String: Any], let entry = files[key] as? [String: Any],
          let status = entry["status"] as? String else { return .absent }
    guard status == "ok" else { return .unreadable(status: status) }
    guard let file = entry["file"] as? String, isCodeFileName(file) else { return .unreadable(status: "unread") }
    return .ok(file: file)
}

/// True for the names `dw` gives the files it keeps: four digits and `.txt`.
func isCodeFileName(_ name: String) -> Bool {
    let bytes = Array(name.utf8)
    return bytes.count == 8 && bytes[0..<4].allSatisfy { $0 >= 48 && $0 <= 57 } && bytes[4...].elementsEqual(".txt".utf8)
}

/// The number of lines of a file, counted as the preview's page cuts rows: at every line feed, a last
/// line without one counts, and a file is never less than one line.
///
/// Why it exists: the rows a preview opens on and the rows its page draws must be counted the same
/// way. Bytes are counted: Swift takes a carriage return with its line feed as one character.
///
/// @param text - The file's text.
/// @returns Its number of lines, at least 1.
func codeLineCount(_ text: String) -> Int {
    var feeds = 0
    var last: UInt8 = 10
    for byte in text.utf8 {
        if byte == 10 { feeds += 1 }
        last = byte
    }
    return max(1, last == 10 ? feeds : feeds + 1)
}

/// The two rows a preview shows in place of code it cannot show, and the row over code whose linked
/// lines are not in the file.
enum CodePreviewNotice {
    /// The second row of every notice: the link itself still works.
    static let second = "リンクをクリックすると GitHub で開きます"

    /// The first row.
    ///
    /// @param status - The entry's status in the index; nil when the index has no entry for the file.
    /// @returns What is said about the file. A status this version does not know reads as `unread`.
    static func first(status: String?) -> String {
        switch status {
        case nil: return "このリンクのコードは、まだ取り込まれていません"
        case "missing": return "このコミットに、このファイルはありません"
        case "not-a-file": return "このリンクが指しているのはファイルではありません"
        case "too-large": return "ファイルが大きいため表示しません（1 MB 超）"
        case "empty": return "このファイルは空です"
        case "binary", "not-utf8": return "テキストとして読めないファイルのため表示しません"
        default: return "コードを読み込めませんでした（手元のクローンにも GitHub にも見つかりません）"
        }
    }

    /// True when the code may still arrive: `dw` was still reading when the reader came to the link,
    /// or a later `dw explain` reads the file after all.
    ///
    /// @param status - The entry's status; nil when there is no entry.
    static func mayArrive(status: String?) -> Bool { status == nil || status == "unread" }

    /// The row over the code when the linked lines are past the end of the file.
    ///
    /// @param fileLines - The file's number of lines.
    static func pastEnd(fileLines: Int) -> String { "この行はファイルにありません（全 \(fileLines) 行）" }

    /// The first notice row when a file has more lines than the preview draws ({@link CodePreviewLayout.maxRows}).
    ///
    /// @param fileLines - The file's number of lines.
    static func tooManyRows(fileLines: Int) -> String {
        "行数が多いため表示しません（全 \(fileLines) 行・上限 \(CodePreviewLayout.maxRows) 行）"
    }
}

// MARK: when a preview shows and goes

/// The times and limits of the code preview.
enum CodePreviewTiming {
    /// Seconds on one link before its preview shows: a pointer that only crosses a link shows nothing.
    static let dwell = 0.3
    /// Seconds still, outside the link and the preview, before the preview closes.
    static let rest = 0.4
    /// Points between two ticks under which the pointer is still.
    static let stillDistance = 1.0
    /// The most previews that stay pinned: pinning one more closes the oldest.
    static let pinLimit = 4
    /// Seconds the primary button is up while a page still reports a selection drag before the HUD ends
    /// that drag: its release never reached the page ({@link dragReleaseLost}).
    static let lostRelease = 0.3
    /// Seconds after a selection drag let go outside its preview during which that selection owns
    /// Command-C without the pointer on the preview ({@link ownsCopyAfterRelease}).
    static let copyAfterRelease = 10.0

    /// Whole milliseconds between two readings of the clock.
    ///
    /// Why it exists: in floating point 100.3 − 100 is just under 0.3, so a rule written in seconds
    /// showed a preview one tick late. The rules count in these whole numbers.
    static func milliseconds(from start: TimeInterval, to end: TimeInterval) -> Int {
        Int(((end - start) * 1000).rounded())
    }
}

/// What one tick of the pointer asks of the previews.
enum CodePreviewStep: Equatable {
    case none
    /// Show this link's code in the unpinned preview, in place of what it showed.
    case show(CodeLink, anchor: CGRect)
    /// Close the unpinned preview.
    case closeUnpinned
}

/// Decides, tick by tick, when the unpinned preview shows and when it closes.
///
/// Why it exists: the preview follows where the pointer rests, and that must be answerable without
/// a screen or a clock ("the pointer left 0.37 s ago: is it still there?"). A link's preview shows
/// once per stay on the link, so a preview the reader closed does not come back under a pointer
/// that never left. Owned by {@link CodePreviews}, which calls {@link CodePreviewHover.step} on the
/// HUD's fast timer; hud-tests/unit holds each row of the table in the spec.
struct CodePreviewHover {
    /// The code link the pointer is on, and since when (nil: it is on none).
    private var candidate: CodeLink?
    private var candidateSince: TimeInterval = 0
    /// True once the candidate's preview was asked for: not again until the pointer left the link.
    private var hasShown = false
    /// Where the pointer was at the previous tick.
    private var lastPoint: CGPoint?
    /// Since when the pointer has been still outside the link and the preview (nil: it is on one of them).
    private var stillSince: TimeInterval?

    /// One tick.
    ///
    /// @param now - The clock, in seconds.
    /// @param point - Where the pointer is on screen.
    /// @param link - The code link the page last said is under the pointer, with its place on screen.
    /// @param unpinned - The frame and the link of the unpinned preview, when there is one. The frame
    ///   is null while that preview is not on screen yet.
    /// @param pinned - The links of the pinned previews.
    /// @param held - True while a selection drag that began in any preview (unpinned or pinned) is
    ///   still down (a primary press on a row, right of its number, which its page reported). Nothing
    ///   shows and nothing closes meanwhile: the reader drags the pointer out of the preview to make
    ///   its code scroll (issue 12).
    /// @returns What to do now.
    mutating func step(now: TimeInterval, point: CGPoint, link: (CodeLink, CGRect)?,
                       unpinned: (CGRect, CodeLink)?, pinned: [CodeLink], held: Bool = false,
                       isCovered: Bool = false) -> CodePreviewStep {
        defer { lastPoint = point }
        // A held drag: the rest and the link waited on are forgotten, and count again from the release
        if held {
            stillSince = nil
            candidate = nil
            return .none
        }
        if let (onLink, anchor) = link {
            // Another link (or the same one again after the pointer left it): its wait starts over
            if candidate != onLink {
                candidate = onLink
                candidateSince = now
                hasShown = false
            }
            // A preview that shows this file with these lines is there already: no second copy
            let isShown = unpinned?.1 == onLink || pinned.contains(onLink)
            if !hasShown, !isShown, CodePreviewTiming.milliseconds(from: candidateSince, to: now) >= Int(CodePreviewTiming.dwell * 1000) {
                hasShown = true
                stillSince = nil
                return .show(onLink, anchor: anchor)
            }
        } else {
            candidate = nil
        }

        guard let (frame, shown) = unpinned else {
            stillSince = nil
            return .none
        }
        // On the link or on the uncovered preview: it stays; a covered preview does not count as under the pointer
        if link?.0 == shown || (!isCovered && frame.contains(point)) {
            stillSince = nil
            return .none
        }
        // Off both: it stays while the pointer moves, and goes once the pointer has rested
        let moved = lastPoint.map { hypot(point.x - $0.x, point.y - $0.y) >= CodePreviewTiming.stillDistance } ?? true
        guard let since = stillSince, !moved else {
            stillSince = now
            return .none
        }
        guard CodePreviewTiming.milliseconds(from: since, to: now) >= Int(CodePreviewTiming.rest * 1000) else { return .none }
        stillSince = nil
        return .closeUnpinned
    }
}

/// Whether the release of a selection drag keeps the selection for Command-C: it pins the preview
/// when that preview follows the pointer, and the selection owns Command-C for a while
/// ({@link ownsCopyAfterRelease}), in a preview pinned before as well.
///
/// Why it exists: a reader who drags a selection out of a preview to make it scroll lets the button
/// go outside it. A preview that follows the pointer would close 0.4 s later and take the selection
/// with it before Command-C could copy it, so such a release keeps the preview, as a press on its pin
/// does (issue 12, design decision 1); and Command-C, which needs the pointer on the panel, would go to
/// the app in front of any preview. Called by {@link CodePreviews} when the page reports that a drag
/// ended with a release of the button (`reason: "up"`).
///
/// @param inside - True when the pointer is on the preview's frame at the release.
/// @param selectionEmpty - True when nothing is selected in its page at the release.
/// @returns True to keep the selection: a release outside the preview with text selected.
///
/// @example
/// ```swift
/// pinsOnRelease(inside: false, selectionEmpty: false) // true
/// pinsOnRelease(inside: true, selectionEmpty: false)  // false: the reader is still on the preview
/// ```
func pinsOnRelease(inside: Bool, selectionEmpty: Bool) -> Bool {
    !inside && !selectionEmpty
}

/// Where the button was let go at the release of a selection drag, as the page's end message says it.
///
/// Why it exists: the HUD decides whether a release outside a preview keeps its selection from where
/// the button was let go; the place of the pointer when the message arrives may lie across the
/// panel's edge from it (issue 12, decision from the review of the pull request). What the page says
/// is data, as for a code link's box ({@link codeLinkPageBox}). Called by {@link CodePreviewPanel}
/// for a release's end message (`reason: "up"`).
///
/// @param x - What the message holds under `x`: CSS px from the view's left edge.
/// @param y - The same under `y`, downwards from the view's top edge.
/// @returns The place in CSS px of the view (it may lie outside the view); nil unless both are
///   numbers no farther from zero than {@link codeLinkBoxLimit}. The caller then reads the pointer.
///
/// @example
/// ```swift
/// codePreviewReleasePlace(x: NSNumber(value: -100), y: NSNumber(value: 47)) // (-100, 47)
/// codePreviewReleasePlace(x: nil, y: NSNumber(value: 47))                   // nil
/// ```
func codePreviewReleasePlace(x: Any?, y: Any?) -> CGPoint? {
    guard let x = x as? NSNumber, let y = y as? NSNumber else { return nil }
    let place = CGPoint(x: x.doubleValue, y: y.doubleValue)
    // A value that is not a number fails the comparison too
    guard abs(place.x) <= codeLinkBoxLimit, abs(place.y) <= codeLinkBoxLimit else { return nil }
    return place
}

/// The request id a preview page echoes back in its `shown` and `drag` messages, or nil when the
/// value is not an integer.
///
/// Why it exists: what the page posts is data, and Swift's `NSNumber` bridges booleans (`true` has
/// `intValue == 1`), so a boolean or fractional value must not match a request id. Called by
/// {@link CodePreviewPanel} to drop messages queued from a file drawn before the current one.
///
/// @param value - What the message holds under `id`.
/// @returns The integer request id, or nil unless `value` is a finite whole number (not a boolean).
func codePreviewMessageID(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double.rounded() == double else { return nil }
    return Int(exactly: double)
}

/// Whether a selection drag that a preview's page still reports is over, its release lost.
///
/// Why it exists: a release the page never hears (the button let go over another app) would leave the
/// page's drag open, scrolling toward the edge the pointer was last near unless a move with no button
/// held stopped it (such a move comes just before a release too, so it does not end the drag).
/// WebKit's own selection autoscroll, which runs outside the view (and over the scroll bars' strips
/// when they show always), never got the release either and would scroll on as well. The HUD sees the
/// button itself, so once it has been up this long it ends the drag in the page
/// (`dwEndDrag('nobutton')`) and hands the web view a release, which ends the press WebKit still holds
/// as the reader's own release would have (the selection stays as dragged); neither pins anything.
/// The wait lets a release that is still on its way from the page's process end the drag the reader's
/// way. Called by {@link CodePreviews} on every tick while a page reports a drag and the primary
/// button is up.
///
/// @param buttonUpSince - When the HUD first saw the primary button up during the drag, on the
///   previews' clock.
/// @param now - The previews' clock now.
/// @returns True from 0.3 s after the button was first seen up.
///
/// @example
/// ```swift
/// dragReleaseLost(buttonUpSince: 100.0, now: 100.29) // false
/// dragReleaseLost(buttonUpSince: 100.0, now: 100.3)  // true
/// ```
func dragReleaseLost(buttonUpSince: TimeInterval, now: TimeInterval) -> Bool {
    CodePreviewTiming.milliseconds(from: buttonUpSince, to: now) >= Int(CodePreviewTiming.lostRelease * 1000)
}

/// Advance the lost-release clock of a single preview's drag and say whether that drag is now over.
///
/// Why it exists: once the primary button has been seen up during a drag, that drag cannot continue.
/// A second press elsewhere inside 0.3 s is a new press, not the same drag, so it must not reset the
/// wait; keeping the first-seen-up time ends the old drag 0.3 s later even while the second press is
/// held. Called by {@link CodePreviewPanel.isDragLost} on every tick while the panel reports a drag.
///
/// @param buttonUpSince - When the primary button was first seen up during this drag, on the
///   previews' clock; nil until the button is first seen up. Updated in place and cleared on expiry.
/// @param buttonDown - True while the primary mouse button is held down now.
/// @param now - The previews' clock now.
/// @returns True once 0.3 s have passed since the button was first seen up for this drag.
func stepLostDrag(buttonUpSince: inout TimeInterval?, buttonDown: Bool, now: TimeInterval) -> Bool {
    if buttonUpSince == nil {
        // Button has stayed down since this drag began: wait starts only once it is seen up
        guard !buttonDown else { return false }
        buttonUpSince = now
    }
    guard let since = buttonUpSince, dragReleaseLost(buttonUpSince: since, now: now) else { return false }
    buttonUpSince = nil
    return true
}

/// Whether a release outside a preview may give its selection Command-C.
///
/// Why it exists: another app may come to the front, or a click may land outside the panel, after the
/// press and before the page's release message reaches the HUD. Such an activation finds no release
/// to end yet, and the release would then give the preview's selection Command-C in the app the reader
/// went to, for up to 10 s. A release takes the key only when nothing took the reader elsewhere since
/// the drag began; the preview is still pinned, the selection stays to be read (issue 12, decision
/// from the review of the pull request). Called by {@link PageSelection.ownCopyAfterRelease}.
///
/// @param dragBeganAt - When the page reported the drag's start, on the previews' clock; nil when the
///   selection heard of no start.
/// @param wentElsewhereAt - When another app last came to the front or a click last landed outside the
///   panel, on the same clock; nil when neither has happened.
/// @returns True when nothing took the reader elsewhere at or after the drag began.
///
/// @example
/// ```swift
/// releaseTakesCopy(dragBeganAt: 100.0, wentElsewhereAt: 99.5)  // true
/// releaseTakesCopy(dragBeganAt: 100.0, wentElsewhereAt: 100.4) // false
/// ```
func releaseTakesCopy(dragBeganAt: TimeInterval?, wentElsewhereAt: TimeInterval?) -> Bool {
    guard let wentElsewhereAt else { return true }
    // The reader went elsewhere, and no start of a drag tells whether before it: the key stays where they went
    guard let dragBeganAt else { return false }
    return wentElsewhereAt < dragBeganAt
}

/// Whether a selection let go outside its code preview still owns Command-C, with the pointer off the preview.
///
/// Why it exists: a release outside a preview with code selected keeps the selection to be copied
/// (it pins a preview that follows the pointer: {@link pinsOnRelease}), but Command-C goes to the HUD
/// only while the pointer is on the panel ({@link PageSelection.canCopy}), and right after such a
/// release it is not: Command-C went to the app in front. For 10 s after the release the selection
/// owns the key wherever the pointer is; a click anywhere, another app coming to the front, another
/// file and a copy end that sooner ({@link PageSelection}). Called by {@link PageSelection.canCopy},
/// and on the previews' tick to end the ownership.
///
/// @param releasedAt - When the selection was let go outside its preview, on the previews' clock; nil
///   when no such release makes the selection own Command-C (none happened, or something ended that).
/// @param now - The previews' clock now.
/// @returns True from the release until 10 s after it.
///
/// @example
/// ```swift
/// ownsCopyAfterRelease(releasedAt: 100.0, now: 109.99) // true
/// ownsCopyAfterRelease(releasedAt: 100.0, now: 110.0)  // false
/// ```
func ownsCopyAfterRelease(releasedAt: TimeInterval?, now: TimeInterval) -> Bool {
    guard let releasedAt else { return false }
    return CodePreviewTiming.milliseconds(from: releasedAt, to: now) < Int(CodePreviewTiming.copyAfterRelease * 1000)
}

// MARK: copying

/// The text the copy button of a preview puts on the clipboard, or nil when there is none to copy.
///
/// Why it exists: a reader takes the code a link points at somewhere else (a chat, an editor, a note)
/// without dragging over it (issue 13). The button copies what the link names, as plain text with no
/// row number. Called by {@link CodePreviewPanel.present}, which hides the button for nil, and copies
/// what it gave when the button is pressed.
///
/// @param text - The file's text; "" for a notice.
/// @param lines - The link's own lines (`CodePreviewContent.link.lines`), not `marked`: `marked` is nil
///   both for a link without lines and for lines past the file's end, and those two differ here.
/// @param isNotice - True when the preview shows a notice in place of code.
/// @returns For lines: those rows of the file that exist, cut as the page cuts them, joined by "\n",
///   with no line break after the last; a row ended by a line feed never carries the "\r" of a CRLF
///   line end, while a lone "\r" at the end of a last row with no line feed stays, as the page keeps
///   it. Spaces and line breaks in it stay as they are. For no lines: the whole file, byte for byte.
///   nil for a notice, an empty file, lines that all lie past the end of the file, and rows whose
///   text is empty (a link to one blank row).
///
/// @example
/// ```swift
/// copyText(text: "a\nb\nc\n", lines: 2...3, isNotice: false) // "b\nc"
/// copyText(text: "a\nb\nc\n", lines: 9...12, isNotice: false) // nil
/// copyText(text: "a\n\nc\n", lines: 2...2, isNotice: false)  // nil
/// ```
func copyText(text: String, lines: ClosedRange<Int>?, isNotice: Bool) -> String? {
    guard !isNotice, !text.isEmpty else { return nil }
    guard let lines else { return text }
    // Bytes, as codeLineCount counts: Swift takes a carriage return with its line feed as one character
    var rows = text.utf8.split(separator: 10, omittingEmptySubsequences: false)
    let endsWithLineFeed = text.utf8.last == 10
    // The last line feed ends the last row and starts none
    if endsWithLineFeed { rows.removeLast() }
    guard lines.lowerBound <= rows.count else { return nil }
    let copied = ((lines.lowerBound - 1)..<min(lines.upperBound, rows.count)).map { index in
        let row = rows[index]
        // Strip "\r" only from a row ended by "\n": a lone "\r" at EOF stays, as the page keeps it
        let hasLineFeed = endsWithLineFeed || index < rows.count - 1
        return String(decoding: hasLineFeed && row.last == 13 ? row.dropLast() : row, as: UTF8.self)
    }.joined(separator: "\n")
    // One blank row: a press would put nothing on the clipboard and still say it copied
    return copied.isEmpty ? nil : copied
}

/// Replace a clipboard's contents without leaving it empty if the write fails.
///
/// Why it exists: AppKit's `NSPasteboard` clears before writing (`clearContents`, then
/// `writeObjects`), so a write that fails after the clear would leave the clipboard empty (issue 20).
/// Building the new payload first avoids clearing on a build failure, and snapshotting the previous
/// contents before clearing lets a failed write restore them. Called by
/// {@link CodePreviews.copyToClipboard}.
///
/// @param prepare - Build the new payload before touching the clipboard; nil aborts without clearing.
/// @param snapshot - Capture the current clipboard contents before clearing; nil when empty.
/// @param clear - Clear the clipboard.
/// @param write - Write a payload to the clipboard; returns true on success.
/// @returns True when the new payload was prepared and written.
func replaceClipboard<Payload>(
    prepare: () -> Payload?,
    snapshot: () -> Payload?,
    clear: () -> Void,
    write: (Payload) -> Bool
) -> Bool {
    guard let payload = prepare() else { return false }
    let previous = snapshot()
    clear()
    if write(payload) { return true }
    if let previous {
        clear()
        _ = write(previous)
    }
    return false
}

/// The tooltip and accessibility label of a preview's copy button: what a press copies. The label
/// stays during a press's feedback, which shows in the tooltip only ({@link CopyFeedback}).
///
/// Why it exists: the button says which rows it puts on the clipboard, in the words of the header's
/// lines (issue 13, design decision 1), so a reader of a link cut at the file's end knows that the
/// rows past it are not copied. Called by {@link CodePreviewPanel.present}.
///
/// @param lines - The link's own lines; nil when it names none.
/// @param fileLines - The file's number of lines ({@link codeLineCount}).
/// @returns "L68–83 をコピー" for rows 68 to 83, the rows that exist for lines cut at the file's end
///   ("L95–100 をコピー" for 95 to 120 in a file of 100), "ファイル全体をコピー" for a link without lines.
func copyLabel(lines: ClosedRange<Int>?, fileLines: Int) -> String {
    guard let lines else { return "ファイル全体をコピー" }
    // Lines that all lie past the end have no button: their own label then stands
    return codeLinesLabel(codePreviewMarked(lines: lines, fileLines: fileLines) ?? lines) + " をコピー"
}

/// What the copy button of a preview shows and says for 1.2 s after a press.
///
/// Why it exists: the reader sees, and VoiceOver says once, whether the code is on the clipboard: a
/// checkmark shows only for a copy that happened, and a failed one shows a warning triangle (issue 13,
/// design decision 2). Made by {@link CodePreviewPanel} from what the clipboard's write reported; the
/// button shows its symbol and tooltip.
enum CopyFeedback: Equatable {
    /// The write to the clipboard reported success.
    case copied
    /// It did not.
    case failed

    /// Seconds the feedback shows; a second press starts them over.
    static let seconds = 1.2

    /// @param wrote - True when the write to the clipboard reported success.
    init(wrote: Bool) { self = wrote ? .copied : .failed }

    /// The symbol shown in place of the button's own: a checkmark for a copy, a warning triangle for a
    /// write the clipboard refused (the panel draws it in the system's yellow).
    var symbol: String { self == .copied ? "checkmark" : "exclamationmark.triangle" }
    /// The tooltip meanwhile, and what VoiceOver is told once. The accessibility label stays what a
    /// press does ({@link copyLabel}).
    var label: String { self == .copied ? "コピーしました" : "コピーできませんでした" }
}

// MARK: rows, size and place

/// The measures of a preview: its header in points, its page in CSS pixels (explainer/code.html).
enum CodePreviewLayout {
    /// Height of the header, in points.
    static let header: CGFloat = 32
    /// Height of one row of code, in CSS pixels: `row × zoom` points.
    static let row: CGFloat = 20
    /// The space over the first row and under the last together, in CSS pixels.
    static let padding: CGFloat = 12
    /// Points between a preview and the explainer, another preview or the edge of the screen.
    static let gap: CGFloat = 10
    /// Points between a preview that lies over the explainer and the row of its link.
    static let rowGap: CGFloat = 6
    static let minWidth: CGFloat = 360
    static let maxWidth: CGFloat = 720
    /// The most of the screen's visible height a preview takes (the note's limit).
    static let heightShare: CGFloat = 0.62
    /// The fewest rows a preview of code is tall enough for.
    static let minRows = 3
    /// Rows before and after the linked lines.
    static let context = 3
    /// Rows a link without lines opens on.
    static let rowsWithoutLines = 20
    /// Rows shown when the linked lines are past the end of the file: the file's last ones.
    static let rowsPastEnd = 7
    /// Maximum rows drawn in one preview: prevents dense 1 MiB files from exhausting WebKit memory.
    static let maxRows = 20_000
}

/// The rows a preview opens on: the linked lines with three before and after.
///
/// @param lines - The linked lines; nil when the link names none.
/// @param fileLines - The file's number of lines.
/// @returns The rows in view when the preview opens: the first 20 for a link without lines, the
///   file's last 7 when the linked lines start past its end.
///
/// @example
/// ```swift
/// codePreviewRows(lines: 289...307, fileLines: 581) // 286...310
/// ```
func codePreviewRows(lines: ClosedRange<Int>?, fileLines: Int) -> ClosedRange<Int> {
    let total = max(1, fileLines)
    guard let lines else { return 1...min(total, CodePreviewLayout.rowsWithoutLines) }
    if lines.lowerBound > total { return max(1, total - CodePreviewLayout.rowsPastEnd + 1)...total }
    return max(1, lines.lowerBound - CodePreviewLayout.context)...min(total, lines.upperBound + CodePreviewLayout.context)
}

/// The rows a preview marks as linked: the linked lines that are in the file.
///
/// @param lines - The linked lines; nil when the link names none.
/// @param fileLines - The file's number of lines.
/// @returns The rows to mark; nil when there are none (no lines, or they start past the end).
func codePreviewMarked(lines: ClosedRange<Int>?, fileLines: Int) -> ClosedRange<Int>? {
    guard let lines, lines.lowerBound <= fileLines else { return nil }
    return lines.lowerBound...min(lines.upperBound, fileLines)
}

/// Height of a preview that shows `rows` rows, in points.
///
/// @param rows - Rows of the page in view (a row over the code counts as one).
/// @param zoom - The page zoom of the reading surfaces (the "explain.zoom" setting).
func codePreviewHeight(rows: Int, zoom: CGFloat) -> CGFloat {
    CodePreviewLayout.header + (CGFloat(rows) * CodePreviewLayout.row + CodePreviewLayout.padding) * zoom
}

/// Distance from a preview's top edge to the middle of one of its rows, in points.
///
/// Why it exists: a preview sits where its first linked row is level with the link, so the eye
/// goes straight from the link to the lines it names. Called by {@link CodePreviews} for the
/// `firstLinkedRowOffset` of {@link codePreviewFrame}.
///
/// @param rowsAbove - Rows of the page above that row when the preview opens.
/// @param zoom - The page zoom of the reading surfaces.
func codePreviewRowOffset(rowsAbove: Int, zoom: CGFloat) -> CGFloat {
    CodePreviewLayout.header + (CodePreviewLayout.padding / 2 + (CGFloat(rowsAbove) + 0.5) * CodePreviewLayout.row) * zoom
}

/// Size of a preview.
///
/// @param rows - Rows it opens on.
/// @param zoom - The page zoom of the reading surfaces.
/// @param visible - The visible frame of the screen the explainer is on.
/// @param room - The width it may take ({@link codePreviewRoom}).
/// @param minRows - The fewest rows it is tall enough for: 3 for code, 2 for a notice.
/// @returns Its size in points: as tall as its rows, at most 0.62 of the visible height; as wide as
///   the room, at most 720 and never under 360. Longer ranges and longer rows scroll.
func codePreviewSize(rows: Int, zoom: CGFloat, visible: CGRect, room: CGFloat, minRows: Int = CodePreviewLayout.minRows) -> CGSize {
    let least = codePreviewHeight(rows: minRows, zoom: zoom)
    let wanted = codePreviewHeight(rows: rows, zoom: zoom)
    return CGSize(width: max(CodePreviewLayout.minWidth, min(CodePreviewLayout.maxWidth, room)),
                  height: max(least, min(wanted, CodePreviewLayout.heightShare * visible.height)))
}

/// A side of the explainer a preview can sit on.
enum CodePreviewSide { case left, right }

/// The side of the explainer a preview sits on, and the width it may take there.
///
/// "Outside the explainer as far as possible": the room on a side is the width between the
/// explainer's edge and the edge of the screen's visible frame, less 10 pt on either side of the
/// preview. The side with more room is taken when it has room for the narrowest preview; a tie goes
/// to the left.
///
/// @param explainer - The explainer's frame on screen.
/// @param visible - The visible frame of the screen the explainer is on.
/// @returns The side and its room; side nil when neither has room: the preview then lies over the
///   explainer, as wide as the explainer less 10 pt on either side.
func codePreviewRoom(explainer: CGRect, visible: CGRect) -> (side: CodePreviewSide?, room: CGFloat) {
    let left = explainer.minX - visible.minX - 2 * CodePreviewLayout.gap
    let right = visible.maxX - explainer.maxX - 2 * CodePreviewLayout.gap
    if max(left, right) >= CodePreviewLayout.minWidth { return left >= right ? (.left, left) : (.right, right) }
    return (nil, explainer.width - 2 * CodePreviewLayout.gap)
}

/// Where a preview sits on screen (bottom-left origin).
///
/// 1. Beside the explainer, on the side {@link codePreviewRoom} gives, 10 pt from its edge.
/// 2. At the height where its first linked row is level with the link, moved up or down to lie
///    inside the visible frame with 10 pt to spare.
/// 3. Clear of the other previews: straight down to 10 pt under the lowest it meets; when that
///    leaves the visible frame, straight up to 10 pt over the highest; when that leaves it too, one
///    column further from the explainer at the height of rule 2, if that column is on screen and
///    free; otherwise the frame of rule 2 stands and the new preview lies in front.
/// 4. No side has room: over the explainer, under the row of the link or over it ({@link popupFrame}),
///    so the row itself stays readable.
///
/// Called by {@link CodePreviews} each time the unpinned preview shows.
///
/// @param size - Its size ({@link codePreviewSize} for the room of {@link codePreviewRoom}).
/// @param link - The link's rectangle on screen.
/// @param firstLinkedRowOffset - Distance from the preview's top edge to the middle of its first linked row.
/// @param explainer - The explainer's frame on screen.
/// @param visible - The visible frame of the screen the explainer is on.
/// @param taken - The frames of the other previews on screen.
/// @param minHeight - The least height it is cut to when it lies over the explainer (3 rows).
/// @returns Its frame.
func codePreviewFrame(size: CGSize, link: CGRect, firstLinkedRowOffset: CGFloat, explainer: CGRect,
                      visible: CGRect, taken: [CGRect], minHeight: CGFloat) -> CGRect {
    let gap = CodePreviewLayout.gap
    guard let side = codePreviewRoom(explainer: explainer, visible: visible).side else {
        // The link's row, from 10 pt inside the explainer's left edge to 10 pt inside its right edge
        let row = CGRect(x: explainer.minX + gap, y: link.minY, width: max(0, explainer.width - 2 * gap), height: link.height)
        let fallback = popupFrame(size: size, anchor: row, visible: visible, sides: [.below, .above], gap: CodePreviewLayout.rowGap, minHeight: minHeight)
        guard !taken.isEmpty, taken.contains(where: { $0.intersects(fallback) }) else { return fallback }
        // Try to clear pinned previews over the explainer while keeping the link's row unobstructed
        let inset = visible.insetBy(dx: 8, dy: 8)
        let width = min(size.width, inset.width)
        let x = min(max(row.minX, inset.minX), max(inset.minX, inset.maxX - width))
        for placement in [PopupSide.below, PopupSide.above] {
            let halfMinY = placement == .below ? inset.minY : row.maxY + CodePreviewLayout.rowGap
            let halfMaxY = placement == .below ? row.minY - CodePreviewLayout.rowGap : inset.maxY
            let halfHeight = halfMaxY - halfMinY
            guard halfHeight >= minHeight else { continue }
            let initialHeight = min(size.height, halfHeight)
            var candidate = CGRect(x: x, y: placement == .below ? halfMaxY - initialHeight : halfMinY, width: width, height: initialHeight)
            for _ in 0...taken.count {
                let met = taken.filter { $0.intersects(candidate) }
                if met.isEmpty { return candidate }
                if placement == .below {
                    let topBound = (met.map(\.minY).min() ?? candidate.minY) - gap
                    let available = topBound - halfMinY
                    if available < minHeight { break }
                    let h = min(candidate.height, available)
                    candidate = CGRect(x: x, y: topBound - h, width: width, height: h)
                } else {
                    let bottomBound = (met.map(\.maxY).max() ?? candidate.maxY) + gap
                    let available = halfMaxY - bottomBound
                    if available < minHeight { break }
                    let h = min(candidate.height, available)
                    candidate = CGRect(x: x, y: bottomBound, width: width, height: h)
                }
            }
        }
        return fallback
    }
    let area = visible.insetBy(dx: gap, dy: gap)
    var beside = CGRect(origin: .zero, size: size)
    beside.origin.x = side == .left ? explainer.minX - gap - size.width : explainer.maxX + gap
    beside.origin.y = link.midY + firstLinkedRowOffset - size.height
    beside.origin.y = min(max(beside.origin.y, area.minY), max(area.minY, area.maxY - size.height))

    func isInside(_ frame: CGRect) -> Bool {
        frame.minX >= area.minX && frame.maxX <= area.maxX && frame.minY >= area.minY && frame.maxY <= area.maxY
    }
    // Step past every preview in the way, one after the other; nil when that leaves the screen
    func cleared(_ start: CGRect, down: Bool) -> CGRect? {
        var frame = start
        for _ in 0...taken.count {
            let met = taken.filter { $0.intersects(frame) }
            if met.isEmpty { return frame }
            frame.origin.y = down ? (met.map(\.minY).min() ?? frame.minY) - gap - frame.height
                                  : (met.map(\.maxY).max() ?? frame.maxY) + gap
            if !isInside(frame) { return nil }
        }
        return nil
    }
    if let frame = cleared(beside, down: true) ?? cleared(beside, down: false) { return frame }
    var column = beside
    column.origin.x += (side == .left ? -1 : 1) * (size.width + gap)
    if isInside(column), !taken.contains(where: { $0.intersects(column) }) { return column }
    return beside
}

/// A preview's frame after its size changed: the same top-left corner, moved to lie on the screen.
///
/// Why it exists: a preview the reader pinned or dragged stays where they put it. When its rows
/// change height (the zoom changed, or a notice became code) it grows downwards from its header,
/// which is what the reader holds it by. Called by {@link CodePreviews} for those two changes.
///
/// @param frame - The frame it has (bottom-left origin).
/// @param size - Its new size.
/// @param visible - The visible frame of its screen.
/// @returns The new frame. One that would leave the visible frame is moved in; one larger than the
///   visible frame keeps its left and its bottom edge on it.
///
/// @example
/// ```swift
/// // A notice 84 pt high whose code arrived, 184 pt high: its top edge stays at 684
/// codePreviewResized(CGRect(x: 272, y: 600, width: 720, height: 84), to: CGSize(width: 720, height: 184),
///                    visible: CGRect(x: 0, y: 0, width: 1728, height: 1079))
/// // (272, 500, 720, 184)
/// ```
func codePreviewResized(_ frame: CGRect, to size: CGSize, visible: CGRect) -> CGRect {
    var next = CGRect(x: frame.minX, y: frame.maxY - size.height, width: size.width, height: size.height)
    next.origin.x = min(max(next.minX, visible.minX), max(visible.minX, visible.maxX - next.width))
    next.origin.y = min(max(next.minY, visible.minY), max(visible.minY, visible.maxY - next.height))
    return next
}

// MARK: guards, pinning, copy tooltips, secrets, and safe I/O

/// Whether `frame` is safe to pass to `NSWindow.setFrame(_:display:)`: finite, positive size, and
/// within `codeLinkBoxLimit` so AppKit never raises an Objective-C exception.
func isValidPanelFrame(_ frame: CGRect) -> Bool {
    guard frame.origin.x.isFinite, frame.origin.y.isFinite, frame.size.width.isFinite, frame.size.height.isFinite,
          frame.size.width > 0, frame.size.height > 0 else { return false }
    return abs(frame.origin.x) <= codeLinkBoxLimit && abs(frame.origin.y) <= codeLinkBoxLimit
        && frame.size.width <= codeLinkBoxLimit && frame.size.height <= codeLinkBoxLimit
}

/// Whether a preview web view may navigate to `url`: only the exact `code.html` file in the state folder.
func isAllowedCodePreviewURL(_ url: URL, codePagePath: String) -> Bool {
    guard url.isFileURL else { return false }
    return url.standardizedFileURL.path == URL(fileURLWithPath: codePagePath).standardizedFileURL.path
}

/// Schemes an explainer page may open externally in a browser or IDE.
func isAllowedExplainerExternalScheme(_ scheme: String?) -> Bool {
    guard let scheme = scheme?.lowercased() else { return false }
    return ["http", "https", "phpstorm", "jetbrains", "vscode", "cursor"].contains(scheme)
}

/// Whether the preview should reload after its web content process terminated `count` times for the current request.
func shouldReloadAfterTermination(count: Int, limit: Int = 2) -> Bool {
    count > 0 && count <= limit
}

/// Whether pinning another preview should evict the oldest pinned preview.
///
/// A selection release outside an unpinned preview keeps the selection without closing a file the
/// reader explicitly pinned; an explicit pin press or drag still caps at `limit`.
func shouldEvictOldestPin(pinnedCount: Int, limit: Int = CodePreviewTiming.pinLimit, fromRelease: Bool) -> Bool {
    !fromRelease && pinnedCount > limit
}

/// Tooltip for the copy button: clarifies when text is selected that the button still copies the link range.
func copyToolTip(baseLabel: String, hasSelection: Bool) -> String {
    guard !baseLabel.isEmpty else { return "" }
    return hasSelection ? "\(baseLabel)（選択部分ではなくリンク範囲）" : baseLabel
}

/// Whether a debounced selection report makes the selection current for Command-C.
///
/// A late report arriving after the user clicked outside the panel must not reclaim Command-C.
func selectionUpdateIsCurrent(reported: String, previous: String, wasCurrent: Bool, clickedOutsideSinceInteraction: Bool) -> Bool {
    guard !reported.isEmpty else { return false }
    if clickedOutsideSinceInteraction { return false }
    return true
}

/// Serialize only the JSON-safe fields `dw explain` reads from a page's `rendered` message.
///
/// Guards against non-JSON values (`NaN`, `Infinity`, `Date`) in a page script message that would
/// otherwise raise an uncatchable Objective-C `NSInvalidArgumentException` in `JSONSerialization`.
func sanitizeRenderedReport(_ body: [String: Any]) -> Data? {
    func safeInt(_ raw: Any?) -> Int {
        // Reject bridged booleans (CFBoolean) and convert without trapping on out-of-Int-range doubles
        guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return 0 }
        let value = num.doubleValue
        guard value.isFinite else { return 0 }
        return Int(exactly: value.rounded(.towardZero)) ?? 0
    }
    var clean: [String: Any] = [
        "type": "rendered",
        "page": safeInt(body["page"]),
        "diagrams": safeInt(body["diagrams"]),
    ]
    if let rawErrors = body["errors"] as? [Any] {
        clean["errors"] = rawErrors.compactMap { $0 as? String }
    } else {
        clean["errors"] = [String]()
    }
    if let buildId = body["buildId"] as? String {
        clean["buildId"] = buildId
    }
    guard JSONSerialization.isValidJSONObject(clean) else { return nil }
    return try? JSONSerialization.data(withJSONObject: clean)
}

/// Read a regular file without following symlinks and without blocking on FIFOs or special files.
///
/// Why it exists: the HUD reads `explain/code/index.json` and `explain/code/files/NNNN.txt` from
/// the state folder; opening with `O_NONBLOCK | O_NOFOLLOW` and verifying `S_ISREG` guarantees a
/// symlink, FIFO, or directory placed there is neither followed nor hung on.
///
/// @param path - Absolute path to the file.
/// @param maxBytes - Maximum bytes accepted; files larger than this return nil.
/// @returns The file's bytes, or nil if absent, non-regular, unreadable, or larger than `maxBytes`.
func readPlainFile(atPath path: String, maxBytes: Int) -> Data? {
    guard maxBytes >= 0 else { return nil }
    let fd = open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW)
    guard fd >= 0 else { return nil }
    defer { close(fd) }
    var st = stat()
    guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size >= 0, st.st_size <= Int64(maxBytes) else {
        return nil
    }
    var result = Data()
    result.reserveCapacity(Int(st.st_size))
    var buffer = [UInt8](repeating: 0, count: 65_536)
    while true {
        let count = read(fd, &buffer, buffer.count)
        if count < 0 {
            if errno == EINTR { continue }
            return nil
        }
        if count == 0 { break }
        if result.count + count > maxBytes { return nil }
        result.append(contentsOf: buffer[0..<count])
    }
    return result
}

/// Secret-masking patterns aligned with `hooks/secrets.ts` for Code preview content.
private enum CodeSecretMasker {
    static let mask = "•••"
    private static let reference = "(?![$`{<%])"
    private static let notPageToken = "(?![A-Za-z0-9_.-]*(?:page|next|continuation|cursor|sync)[_-]?token\\b)"
    private static let urlValue = "[A-Za-z0-9._~%+/=-]"
    private static let namedValue = "[A-Za-z0-9_+/=~@%!^#*-]"
    private static let urlReference = "(?![$`{<]|%(?![0-9A-Fa-f]{2}))"
    private static let credential = "[A-Za-z0-9._~+/=-]"
    private static let longCredential = "(?=\(credential){16})\(credential)*[A-Za-z0-9_~+/=-]"
    private static let machineMade = "(?:(?=\(credential)*\\d)|(?=\(credential)*?[A-Z][a-z]?[A-Z])(?=[A-Z0-9._~+/=-]*[a-z]))"
    private static let basicCredential =
        "(?:(?=[A-Za-z]*[0-9+/=])|(?=[A-Za-z0-9+/]*?[A-Z][a-z]?[A-Z])(?=[A-Z0-9+/=]*[a-z]))"
        + "(?:[A-Za-z0-9+/]{4}){1,256}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?(?![A-Za-z0-9_~+/=-]|\\.[A-Za-z0-9._~+/=-])"

    private static func mixed(_ chars: String) -> String { "(?=\(chars)*\\d)(?=\(chars)*[A-Za-z])" }

    struct Rule {
        let regex: NSRegularExpression
        let template: String
        let accepts: (([String]) -> Bool)?
        let preserveNewlines: Bool
    }

    static let privateKeyBlock = try! NSRegularExpression(
        pattern: "-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\\s\\S]*?-----END \\1PRIVATE KEY-----",
        options: [])

    static let rules: [Rule] = {
        func make(_ pattern: String, _ template: String, options: NSRegularExpression.Options = [],
                  accepts: (([String]) -> Bool)? = nil, preserveNewlines: Bool = false) -> Rule {
            Rule(regex: try! NSRegularExpression(pattern: pattern, options: options), template: template,
                 accepts: accepts, preserveNewlines: preserveNewlines)
        }
        return [
            make("-----BEGIN ([A-Z ]*)PRIVATE KEY-----(?:[ \\t]*[A-Za-z0-9+/=]{40,}|(?:[ \\t]*\\r?\\n[ \\t]*[A-Za-z0-9+/=]+(?=[ \\t]*(?:[\"'`;,)\\]\\r\\n]|$)))+)",
                 "-----BEGIN $1PRIVATE KEY-----\(mask)",
                 accepts: { groups in
                     guard let full = groups.first, let endHeader = full.range(of: "PRIVATE KEY-----") else { return false }
                     return full[endHeader.upperBound...].count >= 40
                 },
                 preserveNewlines: true),
            make("\\b(?:([Bb][Ee][Aa][Rr][Ee][Rr])[ \\t]+\(reference)\(machineMade)\(longCredential)|([Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]:[ \\t]*[Bb][Aa][Ss][Ii][Cc])[ \\t]+\(reference)(?:\(basicCredential)|\(machineMade)\(longCredential)))",
                 "$1$2 \(mask)"),
            make("\\b([Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]:[ \\t]*[Bb][Aa][Ss][Ii][Cc])[ \\t]+\(reference)((?:[A-Za-z0-9+/]{4}){1,256}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)(?![A-Za-z0-9_~+/=-]|\\.[A-Za-z0-9._~+/=-])",
                 "$1 \(mask)", accepts: { groups in
                guard groups.count > 2, let data = Data(base64Encoded: groups[2]),
                      let decoded = String(data: data, encoding: .ascii) else { return false }
                return decoded.contains(":") && decoded.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value <= 0x7E }
            }),
            make("\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}", "eyJ\(mask)"),
            make("\\b(gh[pousr]_|npm_|hf_|gsk_|r8_|lin_api_|ntn_|sbp_|phx_|shp(?:at|ss|ca|pa)_|whsec_|(?:sk|rk)_(?:live|test)_|tvly-(?:dev-)?|xai-|pplx-|dop_v1_)[A-Za-z0-9]{20,}", "$1\(mask)"),
            make("\\b(sk-(?:ant-|proj-|svcacct-)?|github_pat_|glpat-|xox[abeprs]-|ops_eyJ|sntry[su]_|figd_)([A-Za-z0-9_-]{20,})", "$1\(mask)",
                 accepts: { groups in groups.count > 2 && groups[2].contains(where: { $0.isASCII && $0.isNumber }) }),
            make("\\b(AIza(?=[0-9A-Za-z_-]{35})|ya29\\.(?=[A-Za-z0-9._-]{30})|SG\\.(?=[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16})|re_(?=[A-Za-z0-9]{6,}_[A-Za-z0-9]{16}))[A-Za-z0-9._-]{16,}", "$1\(mask)"),
            make("\\b(AKIA|ASIA)[0-9A-Z]{16}\\b", "$1\(mask)"),
            make("(https://hooks\\.slack\\.com/services/T[A-Z0-9]+/B[A-Z0-9]+/|https://(?:ptb\\.|canary\\.)?discord(?:app)?\\.com/api/webhooks/\\d+/)[A-Za-z0-9_-]{20,}", "$1\(mask)"),
            make("([?&]\(notPageToken)[A-Za-z0-9_.-]*(?:signature|sig|token|api[_-]?key|secret|password|passwd|credentials?)=)\(urlReference)\(mixed(urlValue))\(urlValue){16,}",
                 "$1\(mask)", options: [.caseInsensitive]),
            make("(\\b[a-z][a-z0-9+.-]{0,31}://[^\\s:@/]+:)\(reference)\(mixed("[^\\s@/]"))[^\\s@/]{8,}(@)", "$1\(mask)$2", options: [.caseInsensitive]),
            make("\\b(?![A-Za-z0-9_]*(?:PAGE|NEXT|CONTINUATION|CURSOR|SYNC)_?TOKEN=)([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?))=([\"']?)\(reference)\(mixed(namedValue))\(namedValue){12,}\\2(?=$|[\\s;&|)\\]},])",
                 "$1=$2\(mask)$2", options: [.anchorsMatchLines]),
            make("(\"\(notPageToken)[A-Za-z0-9_.-]*(?:api[_-]?key|private[_-]?key|token|secret|password|passwd|credentials?)\"\\s*:\\s*\")\(reference)\(mixed("[^\"\\s]"))[^\"\\s]{12,}(\")",
                 "$1\(mask)$2", options: [.caseInsensitive]),
        ]
    }()
}

/// Mask literal secret shapes in Code preview text using the Bridge's patterns (`hooks/secrets.ts`),
/// preserving line count so linked line numbers never shift.
func maskCodeSecrets(_ text: String) -> String {
    guard !text.isEmpty else { return text }
    var shown = text
    // Multi-line private key blocks: mask each interior line while keeping the exact line count
    let nsInitial = shown as NSString
    let keyMatches = CodeSecretMasker.privateKeyBlock.matches(in: shown, range: NSRange(location: 0, length: nsInitial.length))
    if !keyMatches.isEmpty {
        let mutable = NSMutableString(string: shown)
        for match in keyMatches.reversed() {
            let block = mutable.substring(with: match.range)
            let parts = block.components(separatedBy: "\n")
            if parts.count >= 2 {
                var replaced = [parts[0]]
                for _ in 1..<(parts.count - 1) { replaced.append(CodeSecretMasker.mask) }
                replaced.append(parts[parts.count - 1])
                mutable.replaceCharacters(in: match.range, with: replaced.joined(separator: "\n"))
            } else {
                let kind = mutable.substring(with: match.range(at: 1))
                mutable.replaceCharacters(in: match.range, with: "-----BEGIN \(kind)PRIVATE KEY-----\(CodeSecretMasker.mask)-----END \(kind)PRIVATE KEY-----")
            }
        }
        shown = mutable as String
    }
    for rule in CodeSecretMasker.rules {
        let ns = shown as NSString
        let matches = rule.regex.matches(in: shown, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { continue }
        let mutable = NSMutableString(string: shown)
        for match in matches.reversed() {
            if let accepts = rule.accepts {
                var groups: [String] = []
                for idx in 0..<match.numberOfRanges {
                    let r = match.range(at: idx)
                    groups.append(r.location == NSNotFound ? "" : mutable.substring(with: r))
                }
                guard accepts(groups) else { continue }
            }
            var replacement = rule.regex.replacementString(for: match, in: mutable as String, offset: 0, template: rule.template)
            if rule.preserveNewlines {
                // Keep exact line count for truncated multi-line private keys without emitting a mask on trailing/blank lines
                let raw = mutable.substring(with: match.range)
                let parts = raw.components(separatedBy: "\n")
                if parts.count > 1 {
                    var lines = [replacement]
                    for seg in parts.dropFirst() {
                        let trimmed = seg.trimmingCharacters(in: .whitespacesAndNewlines)
                        if trimmed.isEmpty {
                            lines.append(seg.hasSuffix("\r") ? "\r" : "")
                        } else {
                            lines.append(seg.hasSuffix("\r") ? "\(CodeSecretMasker.mask)\r" : CodeSecretMasker.mask)
                        }
                    }
                    replacement = lines.joined(separator: "\n")
                }
            }
            mutable.replaceCharacters(in: match.range, with: replacement)
        }
        shown = mutable as String
    }
    return shown
}
