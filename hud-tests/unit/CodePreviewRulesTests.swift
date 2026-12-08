// Unit tests of hud/CodePreviewRules.swift: which link is a code link and what it opens (U26 to U29),
// what dw kept for it (U30 to U33), when a preview shows and goes (U34 to U45), which rows it opens on
// (U46 to U49), its size (U50 to U54), its place beside the explainer (U55 to U64), the rarer cases of a
// pointer at rest (U65 to U68), which box of a link is taken from a page's message (U69 and U70), a
// selection drag held in a preview (U78 to U81), whether its release pins the preview (U82 and U83), when
// one whose release never reached the page is over (U98 and U99), where a release was let go (U103 and
// U104), whether such a release may take Command-C (U105 and U106), how long a selection let go outside it
// owns Command-C (U100 and U101), and what the copy button copies (U84 to U90, U96, U97, U102), says it
// copies (U91 to U93) and shows after a press (U94, U95).
// Each test is named by what the reader sees and compares with hard-coded values.
import Foundation

/// The commit of the fixture links.
private let commit = "0123456789abcdef0123456789abcdef01234567"
private let base = "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567"

/// A link to lines 289 to 307 of a 581-line file, and where that link is on screen.
private let boardLink = CodeLink(owner: "acme", repo: "shop", ref: commit, path: "src/board/Board.tsx", lines: 289...307)
private let boardAnchor = CGRect(x: 1100, y: 600, width: 180, height: 18)
/// A second link, lower on the page.
private let parserLink = CodeLink(owner: "acme", repo: "parser", ref: "v5.9.0", path: "lib/Parser.php", lines: 41...58)
private let parserAnchor = CGRect(x: 1100, y: 400, width: 160, height: 18)

/// A 1728 × 1117 screen under its menu bar, and the explainer in its default frame: the right 42%.
private let screen = CGRect(x: 0, y: 0, width: 1728, height: 1079)
private let explainer = CGRect(x: 1002, y: 0, width: 726, height: 1079)
/// Where the preview of `boardLink` sits beside that explainer (U55).
private let boardFrame = CGRect(x: 272, y: 173, width: 720, height: 544)

/// One row of fixtures/code-links/links.tsv.
private struct LinkRow {
    let url: String
    /// What the link should be read as; nil when it is not a code link.
    let expected: CodeLink?
}

/// The rows of the list the three readers of a code link share.
private func linkRows() -> [LinkRow] {
    guard let text = try? String(contentsOfFile: "fixtures/code-links/links.tsv", encoding: .utf8) else { return [] }
    return text.split(separator: "\n").compactMap { line in
        // A comment
        if line.hasPrefix("#") { return nil }
        let cells = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        guard cells.count == 8 else { return nil }
        guard cells[1] == "code" else { return LinkRow(url: cells[0], expected: nil) }
        var lines: ClosedRange<Int>?
        if let first = Int(cells[6]), let last = Int(cells[7]) { lines = first...last }
        return LinkRow(url: cells[0], expected: CodeLink(owner: cells[2], repo: cells[3], ref: cells[4], path: cells[5], lines: lines))
    }
}

/// U26 to U29: which link is a code link, and what a preview opens and says for it.
func codeLinkTests(_ report: TestReport) {
    // Value: protects=the HUD reads every link of the shared list as the list says: 27 code links with their
    //   repository, ref, decoded path and lines (no lines for a line number of ten digits or more, a column
    //   without digits, or text after the lines), and 22 links that are none (a pull request, another host, a
    //   path with "..", ".", an escaped "..", a NUL, DEL or line-break byte, no path at all, an owner,
    //   repository or ref with a character GitHub does not allow);
    //   fails_when=parseCodeLink takes a link the list refuses (a preview for a path outside the repository) or
    //   reads other parts than dw does (the preview then finds no entry for a file dw kept);
    //   no_claim=that dw and the page read the list the same way (scripts/dw-check and packages/codepreview read
    //   the same file); what GitHub itself accepts as a link
    report.test("U26", "every link of the shared list is read as the list says: a code link with its repository, commit, path and lines, or no code link") { expect in
        // Arrange
        let rows = linkRows()
        // Act
        let wrong = rows.compactMap { row -> String? in
            let found = parseCodeLink(row.url)
            return found == row.expected ? nil : "\(row.url) read as \(String(describing: found))"
        }
        // Assert
        expect.equal(rows.count, 50, "rows in fixtures/code-links/links.tsv")
        expect.equal(rows.filter { $0.expected != nil }.count, 28, "rows that are code links")
        expect.equal(wrong, [], "links read otherwise than the list says")
    }

    // Value: protects=the browser opens a github.com file page built from the parts that were read: the path
    //   percent-encoded again, the lines in order, the page's own query and fragment gone, and "?plain=1" before the
    //   lines so that a Markdown file opens on them;
    //   fails_when=the header opens the text the page handed over (a page can run any script), or a path with
    //   brackets or non-ASCII letters is written unencoded;
    //   no_claim=that GitHub serves the page; the link itself, clicked in the explainer, still opens as written
    report.test("U27", "the link a preview opens in the browser is rebuilt from the parts that were read, with the path encoded and the lines in order") { expect in
        // Arrange
        let hrefs = [
            "\(base)/src/board/Board.tsx#L289-L307",
            "\(base)/src/a.ts#L12",
            "\(base)/pages/[id].tsx#L3",
            "\(base)/docs/%E8%A8%AD%E8%A8%88.md#L2",
            "\(base)/README.md?plain=1&x=<script>#L5-L9",
            "\(base)/src/a.ts#usage",
            "https://github.com/Acme/Shop/blob/v5.9.0/lib/Parser.php#L58-L41",
            "\(base)/src/v2/~lib_a-1.ts#L7",
        ]
        // Act
        let urls = hrefs.map { parseCodeLink($0)?.url ?? "not a code link" }
        // Assert
        expect.equal(urls, [
            "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/src/board/Board.tsx?plain=1#L289-L307",
            "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/src/a.ts?plain=1#L12",
            "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/pages/%5Bid%5D.tsx?plain=1#L3",
            "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/docs/%E8%A8%AD%E8%A8%88.md?plain=1#L2",
            "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/README.md?plain=1#L5-L9",
            "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/src/a.ts",
            "https://github.com/acme/shop/blob/v5.9.0/lib/Parser.php?plain=1#L41-L58",
            "https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/src/v2/~lib_a-1.ts?plain=1#L7",
        ], "rebuilt links")
    }

    // Value: protects=a link finds the file dw kept: the key is the repository in lower case, the ref and the
    //   decoded path, as scripts/dw writes it in explain/code/index.json;
    //   fails_when=the key keeps the link's case or its percent-escapes, so a kept file shows "not read yet";
    //   no_claim=that dw writes this key (dw-check A1 and A9 read the index dw wrote)
    report.test("U28", "a file is looked up by its repository in lower case, its commit and its decoded path") { expect in
        // Arrange
        let hrefs = ["\(base)/pages/%5Bid%5D.tsx#L1-L3", "https://github.com/Acme/Shop/blob/v5.9.0/lib/Parser.php#L41-L58"]
        // Act
        let keys = hrefs.map { parseCodeLink($0)?.key ?? "not a code link" }
        // Assert
        expect.equal(keys, ["acme/shop@0123456789abcdef0123456789abcdef01234567:pages/[id].tsx", "acme/shop@v5.9.0:lib/Parser.php"], "keys")
    }

    // Value: protects=the header names the linked lines the way GitHub does, with an en dash for a range;
    //   fails_when=a one-line link reads "L12–12", or a link without lines shows an empty "L";
    //   no_claim=how the header draws the text
    report.test("U29", "the header reads L289–307 for a range, L12 for one line and nothing for a link without lines") { expect in
        // Arrange
        let range: ClosedRange<Int>? = 289...307, one: ClosedRange<Int>? = 12...12, none: ClosedRange<Int>? = nil
        // Act
        let labels = [codeLinesLabel(range), codeLinesLabel(one), codeLinesLabel(none)]
        // Assert
        expect.equal(labels, ["L289–307", "L12", ""], "labels")
    }
}

/// U30 to U33: what dw kept for a link, and what is said when it kept no code.
func codeEntryTests(_ report: TestReport) {
    let index = Data("""
    { "v": 1, "files": {
      "acme/shop@0123456789abcdef0123456789abcdef01234567:src/board/Board.tsx": { "status": "ok", "file": "0007.txt", "lines": 581, "bytes": 18887, "source": "clone" },
      "acme/shop@0123456789abcdef0123456789abcdef01234567:src/board/Gone.tsx": { "status": "missing", "reason": "the path is not in that commit" },
      "acme/shop@0123456789abcdef0123456789abcdef01234567:src/outside.ts": { "status": "ok", "file": "../../settings.json" },
      "acme/shop@0123456789abcdef0123456789abcdef01234567:src/folder.ts": { "status": "ok", "file": "0007.txt/../../x" },
      "acme/shop@0123456789abcdef0123456789abcdef01234567:src/long.ts": { "status": "ok", "file": "00071.txt" },
      "acme/shop@0123456789abcdef0123456789abcdef01234567:src/nofile.ts": { "status": "ok" }
    } }
    """.utf8)

    // Value: protects=a link whose file dw read shows that file; one dw could not show comes with its status;
    //   one dw has not read (no entry, no index, an index cut short) reads as "not read yet";
    //   fails_when=codeEntry reads another key's file, or takes a broken index for an entry;
    //   no_claim=that the file named is on disk (CodePreviews reads it and shows the notice when it is not)
    report.test("U30", "a link finds the code dw kept for it, the reason dw kept none, or nothing yet") { expect in
        // Arrange
        let board = "acme/shop@0123456789abcdef0123456789abcdef01234567:src/board/Board.tsx"
        let gone = "acme/shop@0123456789abcdef0123456789abcdef01234567:src/board/Gone.tsx"
        let cutShort = Data("{ \"v\": 1, \"files\": { \"acme/shop@0123456789abcdef0123456789abcdef01234567:src/board/Board.tsx\": { \"status\": \"ok\", \"fi".utf8)
        // Act
        let kept = codeEntry(key: board, index: index)
        let unreadable = codeEntry(key: gone, index: index)
        let unknown = codeEntry(key: "acme/shop@v5.9.0:lib/Parser.php", index: index)
        let noIndex = codeEntry(key: board, index: nil)
        let broken = codeEntry(key: board, index: cutShort)
        // Assert
        expect.equal(kept, .ok(file: "0007.txt"), "a file dw read")
        expect.equal(unreadable, .unreadable(status: "missing"), "a file that is not in the commit")
        expect.equal(unknown, CodeEntry.absent, "a link without an entry")
        expect.equal(noIndex, CodeEntry.absent, "no index yet")
        expect.equal(broken, CodeEntry.absent, "an index cut short")
    }

    // Value: protects=the HUD reads nothing outside explain/code/files/: an index whose "file" is anything but
    //   four digits and ".txt" shows the "could not be read" notice;
    //   fails_when=the name from the index is joined to the folder as it is, so an index edited by whoever can
    //   write the state folder makes a preview show settings.json or any other file;
    //   no_claim=who can write the state folder (it is mode 0700, checked by dw-check A10)
    report.test("U31", "a kept file's name that is not four digits and .txt is never read") { expect in
        // Arrange
        let prefix = "acme/shop@0123456789abcdef0123456789abcdef01234567:src/"
        // Act
        let entries = ["outside.ts", "folder.ts", "long.ts", "nofile.ts"].map { codeEntry(key: prefix + $0, index: index) }
        let names = ["0007.txt", "9999.txt", "0007.TXT", "7.txt", "0007.txt ", "٠٠٠٧.txt", "0007/txt", "../x.txt", "abcd.txt", "0a07.txt"].map(isCodeFileName)
        // Assert
        expect.equal(entries, [CodeEntry](repeating: .unreadable(status: "unread"), count: 4), "entries whose file name is not of the form")
        expect.equal(names, [true, true, false, false, false, false, false, false, false, false], "names taken as a kept file's")
    }

    // Value: protects=each reason a file shows no code has its own first row, in the reader's language, and
    //   every notice ends with the row that says the link still works; only "not read yet" and "could not be
    //   read" wait for the code to arrive;
    //   fails_when=a status falls through to the wrong row (an empty file reported as unreadable), or a preview
    //   keeps re-reading the index for a file that will never have code;
    //   no_claim=how the rows are drawn (packages/codepreview tests the page)
    report.test("U32", "a link whose code cannot be shown says why in two rows, and only a link that may still get its code waits for it") { expect in
        // Arrange
        let statuses: [String?] = ["missing", "not-a-file", "unread", "too-large", "empty", "binary", "not-utf8", nil, "a-status-of-a-later-dw"]
        // Act
        let rows = statuses.map { CodePreviewNotice.first(status: $0) }
        let waits = statuses.map { CodePreviewNotice.mayArrive(status: $0) }
        // Assert
        expect.equal(rows, [
            "このコミットに、このファイルはありません",
            "このリンクが指しているのはファイルではありません",
            "コードを読み込めませんでした（手元のクローンにも GitHub にも見つかりません）",
            "ファイルが大きいため表示しません（1 MB 超）",
            "このファイルは空です",
            "テキストとして読めないファイルのため表示しません",
            "テキストとして読めないファイルのため表示しません",
            "このリンクのコードは、まだ取り込まれていません",
            "コードを読み込めませんでした（手元のクローンにも GitHub にも見つかりません）",
        ], "first rows")
        expect.equal(CodePreviewNotice.second, "リンクをクリックすると GitHub で開きます", "second row")
        expect.equal(CodePreviewNotice.pastEnd(fileLines: 581), "この行はファイルにありません（全 581 行）", "row over code whose linked lines are past the end")
        expect.equal(waits, [false, false, true, false, false, false, false, true, false], "notices that wait for the code")
    }

    // Value: protects=the rows a preview opens on are counted as its page cuts them: at each line feed, a last
    //   line without one counts, Windows line ends count once;
    //   fails_when=lines are counted as Swift characters or by components(separatedBy:), so a file with a final
    //   line break has one row too many and the last linked rows are off by one;
    //   no_claim=that the page cuts rows the same way (packages/codepreview tests rowsHtml with the same texts)
    report.test("U33", "a file's rows are counted at its line feeds, and a last line without one counts") { expect in
        // Arrange
        let texts = ["a\nb\n", "a\nb", "a\r\nb\r\n", "a\n\n", "\n", "a", ""]
        // Act
        let counts = texts.map(codeLineCount)
        // Assert
        expect.equal(counts, [2, 2, 2, 2, 1, 1, 1], "rows")
    }
}

/// U34 to U45: when the unpinned preview shows and when it closes.
func codePreviewHoverTests(_ report: TestReport) {
    let onBoardLink = CGPoint(x: 1190, y: 609)
    let onParserLink = CGPoint(x: 1180, y: 409)
    let onThePreview = CGPoint(x: 600, y: 400)
    let onEmptyDesktop = CGPoint(x: 120, y: 60)

    // Value: protects=B1's time: the preview is asked for 0.30 s after the pointer came to a code link, with the
    //   link's place on screen, and not at 0.27 s;
    //   fails_when=the dwell is compared in floating point (100.3 − 100 is just under 0.3: one tick late) or is
    //   counted from another moment than the arrival;
    //   no_claim=when the preview is on screen (its page must draw first: hud-preview-check W, and D2 on video)
    report.test("U34", "a code preview shows once the pointer has been on a code link for 0.3 seconds, and not a tick earlier") { expect in
        // Arrange
        var hover = CodePreviewHover()
        // Act
        let atArrival = hover.step(now: 100.0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        let justBefore = hover.step(now: 100.27, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        let atDwell = hover.step(now: 100.3, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        // Assert
        expect.equal(atArrival, .none, "at arrival")
        expect.equal(justBefore, .none, "0.27 s after arrival")
        expect.equal(atDwell, .show(boardLink, anchor: CGRect(x: 1100, y: 600, width: 180, height: 18)), "0.30 s after arrival")
    }

    // Value: protects=a pointer that only crosses a code link on its way shows nothing, however long it then
    //   rests elsewhere;
    //   fails_when=the wait is not dropped when the pointer leaves the link, so a preview pops up 0.3 s after a
    //   link was crossed;
    //   no_claim=how fast the page reports that the pointer left (the page's own test, packages/codepreview)
    report.test("U35", "a pointer that only crosses a code link shows no preview") { expect in
        // Arrange
        var hover = CodePreviewHover()
        let pastTheLink = CGPoint(x: 1400, y: 609)
        // Act
        let steps = [
            hover.step(now: 100.0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: []),
            hover.step(now: 100.2, point: CGPoint(x: 1260, y: 609), link: (boardLink, boardAnchor), unpinned: nil, pinned: []),
            hover.step(now: 100.23, point: pastTheLink, link: nil, unpinned: nil, pinned: []),
            hover.step(now: 100.3, point: pastTheLink, link: nil, unpinned: nil, pinned: []),
            hover.step(now: 101.0, point: pastTheLink, link: nil, unpinned: nil, pinned: []),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .none, .none, .none], "what each tick asked for")
    }

    // Value: protects=moving from one code link to the next starts the 0.3 s over: the second link's preview shows
    //   0.3 s after the pointer came to it;
    //   fails_when=the wait is kept across links, so the second link's code flashes up the moment it is touched;
    //   no_claim=the place the preview takes (U55 to U63)
    report.test("U36", "the wait starts over when the pointer moves to another code link") { expect in
        // Arrange
        var hover = CodePreviewHover()
        // Act
        let steps = [
            hover.step(now: 100.0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: []),
            hover.step(now: 100.2, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: []),
            hover.step(now: 100.21, point: onParserLink, link: (parserLink, parserAnchor), unpinned: nil, pinned: []),
            hover.step(now: 100.3, point: onParserLink, link: (parserLink, parserAnchor), unpinned: nil, pinned: []),
            hover.step(now: 100.5, point: onParserLink, link: (parserLink, parserAnchor), unpinned: nil, pinned: []),
            hover.step(now: 100.51, point: onParserLink, link: (parserLink, parserAnchor), unpinned: nil, pinned: []),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .none, .none, .none, .show(parserLink, anchor: CGRect(x: 1100, y: 400, width: 160, height: 18))],
                     "what each tick asked for")
    }

    // Value: protects=C5: a rest on a link whose file and lines a preview already shows, pinned or not, opens no
    //   second copy;
    //   fails_when=only the unpinned preview is compared, so a pinned file is shown twice, or the unpinned
    //   preview is drawn again every 0.3 s while the pointer rests on its link;
    //   no_claim=that the previews hand over what they show (hud-preview-check W for C5)
    report.test("U37", "resting on a link whose code a preview already shows opens no second copy") { expect in
        // Arrange
        var overTheUnpinned = CodePreviewHover(), overAPinned = CodePreviewHover()
        // Act
        let unpinnedShowsIt = [100.0, 100.3, 101.0].map {
            overTheUnpinned.step(now: $0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        }
        let pinnedShowsIt = [100.0, 100.3, 101.0].map {
            overAPinned.step(now: $0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [parserLink, boardLink])
        }
        // Assert
        expect.equal(unpinnedShowsIt, [.none, .none, .none], "the unpinned preview shows the link")
        expect.equal(pinnedShowsIt, [.none, .none, .none], "a pinned preview shows the link")
    }

    // Value: protects=the same file with other lines is another preview: with lines 289 to 307 pinned, a rest on
    //   a link to lines 12 to 20 of that file shows them;
    //   fails_when=previews are compared by file only, so the second link of a table of links to one file never
    //   shows its lines;
    //   no_claim=which rows the new preview opens on (U46)
    report.test("U38", "a link to other lines of a file that is already pinned shows its own preview") { expect in
        // Arrange
        var hover = CodePreviewHover()
        let otherLines = CodeLink(owner: "acme", repo: "shop", ref: commit, path: "src/board/Board.tsx", lines: 12...20)
        // Act
        _ = hover.step(now: 100.0, point: onBoardLink, link: (otherLines, boardAnchor), unpinned: nil, pinned: [boardLink])
        let atDwell = hover.step(now: 100.3, point: onBoardLink, link: (otherLines, boardAnchor), unpinned: nil, pinned: [boardLink])
        // Assert
        expect.equal(atDwell, .show(otherLines, anchor: CGRect(x: 1100, y: 600, width: 180, height: 18)), "0.30 s after arrival")
    }

    // Value: protects=B4, first half: for 10 s with the pointer resting on the link, and for 10 s with it resting
    //   on the preview, a tick every 0.03 s never closes the preview;
    //   fails_when=the rest is counted while the pointer is on the link or on the preview, so the code goes away
    //   while it is being read;
    //   no_claim=that the preview's frame handed over is where its window is (hud-preview-check W)
    report.test("U39", "the preview stays for as long as the pointer rests on its link or on the preview itself") { expect in
        // Arrange
        var onTheLink = CodePreviewHover(), onThePanel = CodePreviewHover()
        var asked: [CodePreviewStep] = []
        // Act: 334 ticks, 0.03 s apart, are 10 s
        for tick in 0...334 {
            let now = 100.0 + Double(tick) * 0.03
            asked.append(onTheLink.step(now: now, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: (boardFrame, boardLink), pinned: []))
            asked.append(onThePanel.step(now: now, point: onThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: []))
        }
        // Assert
        expect.equal(asked.filter { $0 != .none }, [], "what the ticks asked for other than nothing")
    }

    // Value: protects=B4, second half: off the link and off the preview, a pointer that keeps moving (3 pt a tick
    //   for 3 s, on its way to the preview or anywhere) closes nothing;
    //   fails_when=the preview closes 0.4 s after the pointer left the link, whether or not it rests: the reader
    //   could then never reach a preview that is further than 0.4 s away;
    //   no_claim=a pointer that drifts under 1 pt a tick, which counts as resting (stillDistance)
    report.test("U40", "the preview stays while the pointer is on its way, off the link and off the preview") { expect in
        // Arrange
        var hover = CodePreviewHover()
        var asked: [CodePreviewStep] = []
        // Act: over the explainer, from x 1100 to x 1400, never inside the preview (x 272 to 992)
        for tick in 0...100 {
            let point = CGPoint(x: 1100 + Double(tick) * 3, y: 900)
            asked.append(hover.step(now: 100.0 + Double(tick) * 0.03, point: point, link: nil, unpinned: (boardFrame, boardLink), pinned: []))
        }
        // Assert
        expect.equal(asked.filter { $0 != .none }, [], "what the ticks asked for other than nothing")
    }

    // Value: protects=B4, third part: the preview closes 0.40 s after the pointer came to rest off the link and
    //   off the preview, not at 0.37 s, and a tremble of half a point does not start the rest over;
    //   fails_when=the rest is counted from when the pointer left the link (it closes too early after a long
    //   move), or any sub-point jitter of a hand on a trackpad keeps the preview open for ever;
    //   no_claim=the time on the real clock, which adds up to one tick (0.03 s): D2 reads it from video
    report.test("U41", "the preview closes 0.4 seconds after the pointer came to rest away from the link and the preview") { expect in
        // Arrange
        var hover = CodePreviewHover()
        _ = hover.step(now: 99.97, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        // Act
        let steps = [
            hover.step(now: 100.0, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.2, point: CGPoint(x: 120.5, y: 60), link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.37, point: CGPoint(x: 120.5, y: 60), link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.4, point: CGPoint(x: 120.5, y: 60), link: nil, unpinned: (boardFrame, boardLink), pinned: []),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .none, .closeUnpinned], "what each tick asked for")
    }

    // Value: protects=a move starts the rest over: after 0.3 s at one place and a move, the preview closes 0.4 s
    //   after the pointer stopped at the new place;
    //   fails_when=the rest keeps counting across a move, so a reader who pauses on the way to the preview loses it;
    //   no_claim=moves of under 1 pt (U41)
    report.test("U42", "moving the pointer starts the 0.4 seconds over") { expect in
        // Arrange
        var hover = CodePreviewHover()
        let further = CGPoint(x: 220, y: 160)
        // Act
        let steps = [
            hover.step(now: 100.0, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.3, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.33, point: further, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.7, point: further, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.73, point: further, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .none, .none, .closeUnpinned], "what each tick asked for")
    }

    // Value: protects=B5's other half: a preview the reader closed (a click on the link, ✕) does not come back
    //   under a pointer that never left the link; leaving and coming back shows it again after 0.3 s;
    //   fails_when=the dwell fires again at the next tick, so a click on a link opens GitHub and the preview
    //   pops up again over the browser that came forward;
    //   no_claim=that a mouse-down closes the preview (the OutsideClickWatcher: hud-preview-check W for B5)
    report.test("U43", "a preview the reader closed does not come back until the pointer has left its link and returned") { expect in
        // Arrange
        var hover = CodePreviewHover()
        let offTheLink = CGPoint(x: 1400, y: 609)
        _ = hover.step(now: 100.0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        let shown = hover.step(now: 100.3, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        _ = hover.step(now: 100.6, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        // Act: the reader closes it at 100.8 and the pointer stays on the link; later it leaves and comes back
        let afterClosing = [100.9, 101.5, 103.0].map {
            hover.step(now: $0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        }
        _ = hover.step(now: 104.0, point: offTheLink, link: nil, unpinned: nil, pinned: [])
        let back = hover.step(now: 104.5, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        let backAndWaited = hover.step(now: 104.8, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        // Assert
        expect.equal(shown, .show(boardLink, anchor: CGRect(x: 1100, y: 600, width: 180, height: 18)), "first rest")
        expect.equal(afterClosing, [.none, .none, .none], "after the reader closed it, the pointer still on the link")
        expect.equal(back, .none, "back on the link")
        expect.equal(backAndWaited, .show(boardLink, anchor: CGRect(x: 1100, y: 600, width: 180, height: 18)), "0.30 s after coming back")
    }

    // Value: protects=B6: with one preview open, 0.3 s on a second code link asks for that link in the same
    //   preview, before the first one would have closed (0.4 s);
    //   fails_when=the open preview is closed first and a new one opens, or the second link waits for the first
    //   preview to go;
    //   no_claim=that the panel is reused and moved (hud-preview-check W for B6)
    report.test("U44", "resting on a second code link shows that link in place of the first") { expect in
        // Arrange
        var hover = CodePreviewHover()
        _ = hover.step(now: 99.97, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        // Act
        let steps = [100.0, 100.15, 100.27, 100.3].map {
            hover.step(now: $0, point: onParserLink, link: (parserLink, parserAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        }
        // Assert
        expect.equal(steps, [.none, .none, .none, .show(parserLink, anchor: CGRect(x: 1100, y: 400, width: 160, height: 18))], "what each tick asked for")
    }

    // Value: protects=a preview that was asked for and is not on screen yet (its page is still drawing) is not
    //   closed while the pointer rests on its link, and no second request is made for it;
    //   fails_when=a preview without a frame on screen counts as "the pointer is on neither", so slow pages
    //   close before they show;
    //   no_claim=how long a page takes to draw (measured on the scratch HUD)
    report.test("U45", "a preview that is still drawing is neither asked for twice nor closed while the pointer rests on its link") { expect in
        // Arrange
        var hover = CodePreviewHover()
        _ = hover.step(now: 100.0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        _ = hover.step(now: 100.3, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: nil, pinned: [])
        // Act: its frame is not known yet
        let steps = [100.33, 100.6, 101.2].map {
            hover.step(now: $0, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: (CGRect.null, boardLink), pinned: [])
        }
        // Assert
        expect.equal(steps, [.none, .none, .none], "what each tick asked for")
    }
}

/// U46 to U49: the rows a preview opens on and the rows it marks.
func codePreviewRowTests(_ report: TestReport) {
    // Value: protects=B2: a link to lines 289 to 307 of a 581-line file opens on rows 286 to 310 with rows 289 to
    //   307 marked;
    //   fails_when=the context is not three rows on either side, or the marked rows include the context;
    //   no_claim=that the page puts row 286 at the top (hud-preview-check W for B2)
    report.test("U46", "a preview opens on the linked lines with three rows before and after, and marks the linked lines") { expect in
        // Arrange
        let lines: ClosedRange<Int>? = 289...307
        // Act
        let rows = codePreviewRows(lines: lines, fileLines: 581)
        let marked = codePreviewMarked(lines: lines, fileLines: 581)
        // Assert
        expect.equal(rows, 286...310, "rows it opens on")
        expect.equal(marked, 289...307, "rows marked")
    }

    // Value: protects=at the start and at the end of a file the rows stop at the file's first and last row, and
    //   a link to the very last row opens on it with its three rows before, marked;
    //   fails_when=row 0 or a row past the end is asked of the page (an empty band under the last line), or the
    //   last row of a file is taken for a line past its end (the note "この行はファイルにありません" on a line that is there);
    //   no_claim=files of more than Int.max lines
    report.test("U47", "near the start or the end of a file the preview stops at the file's first and last row") { expect in
        // Arrange
        let atTheStart: ClosedRange<Int>? = 2...3, atTheEnd: ClosedRange<Int>? = 579...581, oneLineFile: ClosedRange<Int>? = 1...1
        let theLastRow: ClosedRange<Int>? = 581...581
        // Act
        let rows = [codePreviewRows(lines: atTheStart, fileLines: 581), codePreviewRows(lines: atTheEnd, fileLines: 581),
                    codePreviewRows(lines: oneLineFile, fileLines: 1), codePreviewRows(lines: theLastRow, fileLines: 581)]
        let markedLastRow = codePreviewMarked(lines: theLastRow, fileLines: 581)
        // Assert
        expect.equal(rows, [1...6, 576...581, 1...1, 578...581], "rows it opens on")
        expect.equal(markedLastRow, 581...581, "rows marked for a link to the last row")
    }

    // Value: protects=a link without lines opens on the file's first 20 rows (all of a shorter file) and marks none;
    //   fails_when=a link without lines shows nothing, or a 2-line file gets a preview 20 rows tall;
    //   no_claim=the preview's height (U50)
    report.test("U48", "a link that names no lines opens on the first 20 rows of the file, or on all of a shorter file") { expect in
        // Arrange
        let none: ClosedRange<Int>? = nil
        // Act
        let rows = [codePreviewRows(lines: none, fileLines: 581), codePreviewRows(lines: none, fileLines: 2)]
        let marked = codePreviewMarked(lines: none, fileLines: 581)
        // Assert
        expect.equal(rows, [1...20, 1...2], "rows it opens on")
        expect.equal(marked, nil, "rows marked")
    }

    // Value: protects=lines past the end of the file open on the file's last 7 rows with nothing marked, and a
    //   range that starts inside the file marks only the rows that exist;
    //   fails_when=a stale link (the file got shorter) opens an empty preview or marks rows that are not there;
    //   no_claim=the row that says so over the code (U32 for its text, the panel for showing it)
    report.test("U49", "lines past the end of a file open on its last rows and mark nothing that is not there") { expect in
        // Arrange
        let pastTheEnd: ClosedRange<Int>? = 600...620, overTheEnd: ClosedRange<Int>? = 580...600, inATwoLineFile: ClosedRange<Int>? = 10...10
        // Act
        let rows = [codePreviewRows(lines: pastTheEnd, fileLines: 581), codePreviewRows(lines: overTheEnd, fileLines: 581),
                    codePreviewRows(lines: inATwoLineFile, fileLines: 2)]
        let marked = [codePreviewMarked(lines: pastTheEnd, fileLines: 581), codePreviewMarked(lines: overTheEnd, fileLines: 581),
                      codePreviewMarked(lines: inATwoLineFile, fileLines: 2)]
        // Assert
        expect.equal(rows, [575...581, 577...581, 1...2], "rows it opens on")
        expect.equal(marked, [nil, 580...581, nil], "rows marked")
    }
}

/// U50 to U54: how large a preview is and which side of the explainer it takes.
func codePreviewSizeTests(_ report: TestReport) {
    // Value: protects=a preview is as tall as its rows: 32 pt of header, 20 pt a row and 12 pt around them
    //   (25 rows: 544 pt, 7 rows: 184 pt), and 720 pt wide where there is room;
    //   fails_when=the header or the page's paddings are left out, so the last row is cut or a band is left under it;
    //   no_claim=that the page's rows are 20 px (packages/codepreview and hud-preview-check W for B2)
    report.test("U50", "a preview is as tall as the rows it opens on") { expect in
        // Arrange
        let room: CGFloat = 982
        // Act
        let sizes = [codePreviewSize(rows: 25, zoom: 1, visible: screen, room: room), codePreviewSize(rows: 7, zoom: 1, visible: screen, room: room)]
        // Assert
        expect.equal(sizes, [CGSize(width: 720, height: 544), CGSize(width: 720, height: 184)], "sizes")
    }

    // Value: protects=a long range takes at most 0.62 of the screen's visible height (668.98 pt of 1079) and
    //   scrolls for the rest;
    //   fails_when=a link to 200 lines opens a preview taller than the screen;
    //   no_claim=that the page scrolls (hud-preview-check W for B2)
    report.test("U51", "a preview of many lines is at most 0.62 of the screen's height") { expect in
        // Arrange
        let rows = 200
        // Act
        let size = codePreviewSize(rows: rows, zoom: 1, visible: screen, room: 982)
        // Assert
        expect.near(Double(size.height), 668.98, within: 0.001, "height")
        expect.equal(size.width, 720, "width")
    }

    // Value: protects=the width follows the room beside the explainer between 360 and 720 pt;
    //   fails_when=a preview is wider than its room (it runs under the explainer) or narrower than 360 pt
    //   (code lines are unreadable);
    //   no_claim=the place (U55 to U63)
    report.test("U52", "a preview is as wide as the room beside the explainer, at most 720 points and never under 360") { expect in
        // Arrange
        let rooms: [CGFloat] = [300, 500, 2000]
        // Act
        let widths = rooms.map { codePreviewSize(rows: 7, zoom: 1, visible: screen, room: $0).width }
        // Assert
        expect.equal(widths, [360, 500, 720], "widths")
    }

    // Value: protects=a one-line link is still 3 rows tall (104 pt), a notice is exactly its 2 rows (84 pt), and
    //   with the reading surfaces zoomed to 150% rows and paddings grow with the page (7 rows: 260 pt) while the
    //   header stays 32 pt;
    //   fails_when=the paddings are not zoomed (a band of 6 pt is cut from the last row at 150%), or a notice
    //   gets an empty third row;
    //   no_claim=the zoom the web view applies (hud-preview-check W reads the page's own geometry)
    report.test("U53", "a preview is at least 3 rows tall, a notice is its 2 rows, and both grow with the text size") { expect in
        // Arrange
        let room: CGFloat = 982
        // Act
        let oneLine = codePreviewSize(rows: 1, zoom: 1, visible: screen, room: room)
        let notice = codePreviewSize(rows: 2, zoom: 1, visible: screen, room: room, minRows: 2)
        let zoomed = codePreviewSize(rows: 7, zoom: 1.5, visible: screen, room: room)
        let firstLinkedRow = [codePreviewRowOffset(rowsAbove: 3, zoom: 1), codePreviewRowOffset(rowsAbove: 3, zoom: 1.5), codePreviewRowOffset(rowsAbove: 0, zoom: 1)]
        // Assert
        expect.equal(oneLine.height, 104, "height for one linked line")
        expect.equal(notice.height, 84, "height of a notice")
        expect.equal(zoomed.height, 260, "height of 7 rows at 150%")
        expect.equal(firstLinkedRow, [108, 146, 48], "distance from the preview's top to the middle of its fourth row, the same at 150%, and of its first row")
    }

    // Value: protects="outside the explainer as far as possible": the side with more room is taken when it holds
    //   the narrowest preview (360 pt and 10 pt on either side of it: 380 pt is enough, to the point), a tie goes
    //   to the left, and with no such side the preview may be as wide as the explainer less 20 pt;
    //   fails_when=the preview takes the narrower side, or lies over the explainer although a side has room;
    //   no_claim=the visible frame of a second screen (the panel hands over the explainer's own screen)
    report.test("U54", "a preview takes the side of the explainer with more room, the left one when both are equal, and neither when both are too narrow") { expect in
        // Arrange
        let onTheRight = explainer
        let onTheLeft = CGRect(x: 0, y: 0, width: 726, height: 1079)
        let inTheMiddle = CGRect(x: 501, y: 0, width: 726, height: 1079)
        let wide = CGRect(x: 300, y: 0, width: 1128, height: 1079)
        let wholeScreen = screen
        let leavingJust380 = CGRect(x: 380, y: 0, width: 1248, height: 1079)
        // Act
        let found = [onTheRight, onTheLeft, inTheMiddle, wide, wholeScreen, leavingJust380].map { codePreviewRoom(explainer: $0, visible: screen) }
        // Assert
        expect.equal(found.map(\.side), [.left, .right, .left, nil, nil, .left], "sides")
        expect.equal(found.map(\.room), [982, 982, 481, 1108, 1708, 360], "room")
    }
}

/// U55 to U63: where a preview sits.
func codePreviewFrameTests(_ report: TestReport) {
    /// 7 rows: a link to one line.
    let small = CGSize(width: 720, height: 184)
    /// 25 rows: `boardLink`.
    let large = CGSize(width: 720, height: 544)
    /// The middle of the fourth row from the top: the first linked row, three rows of context above it.
    let offset: CGFloat = 108
    let threeRows: CGFloat = 104

    // Value: protects=B1: with the explainer in its default frame the preview lies left of it, 10 pt from its
    //   edge, wholly outside it and inside the screen, its first linked row level with the link;
    //   fails_when=the preview covers the page being read, or opens at a fixed height so the eye must search for
    //   the linked lines;
    //   no_claim=that the window is put at this frame (hud-preview-check W for B1)
    report.test("U55", "beside an explainer on the right of the screen, the preview sits on its left with the first linked row level with the link") { expect in
        // Arrange
        let link = boardAnchor
        // Act
        let frame = codePreviewFrame(size: large, link: link, firstLinkedRowOffset: offset, explainer: explainer, visible: screen, taken: [], minHeight: threeRows)
        // Assert
        expect.equal(frame, CGRect(x: 272, y: 173, width: 720, height: 544), "frame")
        expect.equal(frame.maxY - offset, 609, "height of the first linked row's middle on screen (the link's middle is 609)")
        expect.isTrue(!frame.intersects(explainer), found: "a frame that meets the explainer: \(frame)", expected: "none of it over the explainer")
    }

    // Value: protects=an explainer the reader moved to the left of the screen gets its previews on the right, 10 pt
    //   from its edge;
    //   fails_when=the side is fixed to the left, so the preview covers the explainer or leaves the screen;
    //   no_claim=an explainer in the middle (U54 and U63)
    report.test("U56", "beside an explainer on the left of the screen, the preview sits on its right") { expect in
        // Arrange
        let onTheLeft = CGRect(x: 0, y: 0, width: 726, height: 1079)
        let link = CGRect(x: 100, y: 600, width: 180, height: 18)
        // Act
        let frame = codePreviewFrame(size: large, link: link, firstLinkedRowOffset: offset, explainer: onTheLeft, visible: screen, taken: [], minHeight: threeRows)
        // Assert
        expect.equal(frame, CGRect(x: 736, y: 173, width: 720, height: 544), "frame")
    }

    // Value: protects=a link near the top or the bottom of the screen keeps its preview on screen, 10 pt from the edge;
    //   fails_when=the preview follows the link past the menu bar or the bottom edge, where its header or its
    //   last rows cannot be reached;
    //   no_claim=the Dock's place (the visible frame handed over leaves it out)
    report.test("U57", "a preview for a link near the top or the bottom of the screen stays on the screen") { expect in
        // Arrange
        let nearTheTop = CGRect(x: 1100, y: 1040, width: 180, height: 18)
        let nearTheBottom = CGRect(x: 1100, y: 100, width: 180, height: 18)
        // Act
        let frames = [nearTheTop, nearTheBottom].map {
            codePreviewFrame(size: large, link: $0, firstLinkedRowOffset: offset, explainer: explainer, visible: screen, taken: [], minHeight: threeRows)
        }
        // Assert
        expect.equal(frames, [CGRect(x: 272, y: 525, width: 720, height: 544), CGRect(x: 272, y: 10, width: 720, height: 544)], "frames")
    }

    // Value: protects=C2: with one preview pinned where the new one would open, the new one opens 10 pt under it
    //   and meets it nowhere, also when the space over the pinned one is free too;
    //   fails_when=the second preview opens on top of the pinned one, hiding the code that was pinned to compare,
    //   or goes over it one time and under it the next;
    //   no_claim=previews the reader dragged over each other afterwards
    report.test("U58", "a second preview opens under a pinned one that is in its way") { expect in
        // Arrange
        let pinned = CGRect(x: 272, y: 500, width: 720, height: 400)
        let lowPinned = CGRect(x: 272, y: 500, width: 720, height: 150)
        // Act
        let frame = codePreviewFrame(size: small, link: boardAnchor, firstLinkedRowOffset: offset, explainer: explainer, visible: screen, taken: [pinned], minHeight: threeRows)
        let withRoomOverIt = codePreviewFrame(size: small, link: boardAnchor, firstLinkedRowOffset: offset, explainer: explainer, visible: screen, taken: [lowPinned], minHeight: threeRows)
        // Assert
        expect.equal(frame, CGRect(x: 272, y: 306, width: 720, height: 184), "frame")
        expect.isTrue(!frame.intersects(pinned), found: "a frame that meets the pinned preview: \(frame)", expected: "clear of it")
        expect.equal(withRoomOverIt, CGRect(x: 272, y: 306, width: 720, height: 184), "frame when the space over the pinned preview is free too")
    }

    // Value: protects=with no room under the pinned preview, the new one opens 10 pt over it;
    //   fails_when=the new preview is pushed off the bottom of the screen, or gives up and covers the pinned one
    //   although the space over it is free;
    //   no_claim=a screen too low for both (U60)
    report.test("U59", "a second preview opens over a pinned one when there is no room under it") { expect in
        // Arrange
        let pinned = boardFrame
        // Act
        let frame = codePreviewFrame(size: small, link: boardAnchor, firstLinkedRowOffset: offset, explainer: explainer, visible: screen, taken: [pinned], minHeight: threeRows)
        // Assert
        expect.equal(frame, CGRect(x: 272, y: 727, width: 720, height: 184), "frame")
        expect.isTrue(!frame.intersects(pinned), found: "a frame that meets the pinned preview: \(frame)", expected: "clear of it")
    }

    // Value: protects=with three pinned previews filling the side from top to bottom and no second column on a
    //   1728 pt screen, the new preview opens where it would have opened alone, in front of them;
    //   fails_when=the search for a free place loops, or puts the preview off the screen;
    //   no_claim=which preview is in front (the window server's order: the panel is ordered front when shown)
    report.test("U60", "with pinned previews filling the side of the explainer, a new one opens in front of them, level with its link") { expect in
        // Arrange
        let pinned = [CGRect(x: 272, y: 500, width: 720, height: 400), CGRect(x: 272, y: 300, width: 720, height: 190),
                      CGRect(x: 272, y: 100, width: 720, height: 190)]
        // Act
        let frame = codePreviewFrame(size: small, link: boardAnchor, firstLinkedRowOffset: offset, explainer: explainer, visible: screen, taken: pinned, minHeight: threeRows)
        // Assert
        expect.equal(frame, CGRect(x: 272, y: 533, width: 720, height: 184), "frame")
    }

    // Value: protects=on a wide screen (2560 pt) with the column beside the explainer filled, the new preview
    //   takes the next column, 10 pt further from the explainer than the first, level with its link;
    //   fails_when=the next column is never tried, so wide screens stack previews on top of each other, or it is
    //   taken although a pinned preview stands there;
    //   no_claim=a third column (not tried: five previews at most are on screen)
    report.test("U61", "on a wide screen a new preview takes the next column when the first is full") { expect in
        // Arrange
        let wideScreen = CGRect(x: 0, y: 0, width: 2560, height: 1400)
        let wideExplainer = CGRect(x: 1800, y: 0, width: 760, height: 1400)
        let link = CGRect(x: 1900, y: 700, width: 180, height: 18)
        let pinned = [CGRect(x: 1070, y: 10, width: 720, height: 680), CGRect(x: 1070, y: 700, width: 720, height: 690)]
        // Act
        let frame = codePreviewFrame(size: small, link: link, firstLinkedRowOffset: offset, explainer: wideExplainer, visible: wideScreen, taken: pinned, minHeight: threeRows)
        let inTheNextColumn = CGRect(x: 340, y: 600, width: 720, height: 300)
        let withBothTaken = codePreviewFrame(size: small, link: link, firstLinkedRowOffset: offset, explainer: wideExplainer, visible: wideScreen,
                                             taken: pinned + [inTheNextColumn], minHeight: threeRows)
        // Assert
        expect.equal(frame, CGRect(x: 340, y: 633, width: 720, height: 184), "frame")
        expect.equal(withBothTaken, CGRect(x: 1070, y: 633, width: 720, height: 184), "frame when a pinned preview stands in the next column too: in front of the first column")
    }

    // Value: protects=B8: with the explainer as wide as the screen the preview lies over it, under the row of the
    //   link when all of it fits there (a link at the top), over the row when it fits there (a link at the
    //   bottom), and cut to the roomier side when it fits on neither (a link in the middle): never over the row
    //   of the link itself;
    //   fails_when=the preview covers the link the pointer rests on (the pointer is then on the preview and
    //   the link can no longer be clicked), is taller than the room on its side of the row, or a preview that
    //   fits on both sides goes over the row (it then hides the lines the reader has just read);
    //   no_claim=an explainer that is not on the screen's left edge (popupFrame lines the preview up with the
    //   explainer's left edge plus 10 pt)
    report.test("U62", "when no side of the explainer has room, the preview lies over it, under or over the row of the link and never on it") { expect in
        // Arrange
        let atTheTop = CGRect(x: 700, y: 1000, width: 180, height: 18)
        let inTheMiddle = CGRect(x: 700, y: 540, width: 180, height: 18)
        let atTheBottom = CGRect(x: 700, y: 60, width: 180, height: 18)
        // Act
        let frames = [atTheTop, inTheMiddle, atTheBottom].map {
            codePreviewFrame(size: large, link: $0, firstLinkedRowOffset: offset, explainer: screen, visible: screen, taken: [], minHeight: threeRows)
        }
        let rows = [atTheTop, inTheMiddle, atTheBottom].map { CGRect(x: 0, y: $0.minY, width: 1728, height: $0.height) }
        let smallInTheMiddle = codePreviewFrame(size: small, link: inTheMiddle, firstLinkedRowOffset: offset, explainer: screen, visible: screen, taken: [], minHeight: threeRows)
        // Assert
        expect.equal(smallInTheMiddle, CGRect(x: 10, y: 350, width: 720, height: 184), "frame of a preview that fits on both sides of the row: under it")
        expect.equal(frames, [CGRect(x: 10, y: 450, width: 720, height: 544), CGRect(x: 10, y: 8, width: 720, height: 526),
                              CGRect(x: 10, y: 84, width: 720, height: 544)], "frames")
        expect.equal(zip(frames, rows).map { $0.intersects($1) }, [false, false, false], "frames that meet the row of their link")
    }

    // Value: protects=an explainer in the middle of the screen with 481 pt on either side gets its preview on the
    //   left, 481 pt wide at most and 10 pt from the explainer and from the screen's edge;
    //   fails_when=the preview is sized for one side and placed on the other, or the 10 pt on either side of it
    //   are counted once;
    //   no_claim=sides narrower than 360 pt (U54 and U62)
    report.test("U63", "beside an explainer in the middle of the screen, the preview fits between the explainer and the screen's edge") { expect in
        // Arrange
        let inTheMiddle = CGRect(x: 501, y: 0, width: 726, height: 1079)
        let link = CGRect(x: 600, y: 600, width: 180, height: 18)
        // Act
        let found = codePreviewRoom(explainer: inTheMiddle, visible: screen)
        let size = codePreviewSize(rows: 7, zoom: 1, visible: screen, room: found.room)
        let frame = codePreviewFrame(size: size, link: link, firstLinkedRowOffset: offset, explainer: inTheMiddle, visible: screen, taken: [], minHeight: threeRows)
        // Assert
        expect.equal(frame, CGRect(x: 10, y: 533, width: 481, height: 184), "frame")
    }

    // Value: protects=a preview the reader pinned keeps its header where they put it when its rows change height
    //   (a notice 84 pt high whose code arrived, the zoom changed), and stays on the screen;
    //   fails_when=it grows upwards from its bottom edge, jumps back beside the explainer, or ends partly off the
    //   screen;
    //   no_claim=which previews are resized and when (CodePreviews, checked on a real HUD by hud-preview-check)
    report.test("U64", "a pinned preview whose height changes keeps its top-left corner and stays on the screen") { expect in
        // Arrange
        let notice = CGRect(x: 272, y: 600, width: 720, height: 84)
        let lowOnTheScreen = CGRect(x: 272, y: 173, width: 720, height: 84)
        let nearTheRightEdge = CGRect(x: 1200, y: 600, width: 360, height: 84)
        // Act
        let grown = codePreviewResized(notice, to: CGSize(width: 720, height: 184), visible: screen)
        let movedUp = codePreviewResized(lowOnTheScreen, to: CGSize(width: 720, height: 544), visible: screen)
        let movedLeft = codePreviewResized(nearTheRightEdge, to: CGSize(width: 720, height: 184), visible: screen)
        let tallerThanTheScreen = codePreviewResized(notice, to: CGSize(width: 720, height: 1200), visible: screen)
        // Assert
        expect.equal(grown, CGRect(x: 272, y: 500, width: 720, height: 184), "a notice whose code arrived")
        expect.equal(movedUp, CGRect(x: 272, y: 0, width: 720, height: 544), "one that would leave the bottom of the screen")
        expect.equal(movedLeft, CGRect(x: 1008, y: 500, width: 720, height: 184), "one that would leave the right edge")
        expect.equal(tallerThanTheScreen, CGRect(x: 272, y: 0, width: 720, height: 1200), "one taller than the screen")
    }
}

/// U65 to U68: when the wait for a pointer at rest starts, in the cases a reader meets less often.
func codePreviewRestTests(_ report: TestReport) {
    let onBoardLink = CGPoint(x: 1190, y: 609)
    let onParserLink = CGPoint(x: 1180, y: 409)
    let onEmptyDesktop = CGPoint(x: 120, y: 60)

    // Value: protects=a pointer on its way moves: 2 pt between two ticks is a move, so the preview stays;
    //   fails_when=the distance that counts as rest grows (to 3 pt, say), so a slow hand on its way to the
    //   preview loses it;
    //   no_claim=a tremble of under 1 pt, which is rest (U41)
    report.test("U65", "a pointer that moves two points between ticks is on its way: the preview stays") { expect in
        // Arrange
        var hover = CodePreviewHover()
        // Act: 2 pt to the right and back, every 0.03 s, for 0.6 s
        let steps = (0...20).map { tick in
            hover.step(now: 100.0 + Double(tick) * 0.03, point: CGPoint(x: 120 + (tick % 2 == 0 ? 0 : 2), y: 60), link: nil,
                       unpinned: (boardFrame, boardLink), pinned: [])
        }
        // Assert
        expect.equal(steps, [CodePreviewStep](repeating: .none, count: 21), "what each tick asked for")
    }

    // Value: protects=B11's time: a preview that has just taken a second link stays 0.40 s after that link was
    //   scrolled away from under the resting pointer, counted from the scroll;
    //   fails_when=the rest is still counted from when the pointer came to the second link, so the preview
    //   closes 0.1 s after the scroll;
    //   no_claim=that the page reports the scroll (the page waits 0.35 s after the last scroll: packages/codepreview)
    report.test("U66", "a preview that has just taken a second link stays 0.4 seconds after that link was scrolled away") { expect in
        // Arrange: the preview of one link is open; the pointer comes to a second link at 100.0
        var hover = CodePreviewHover()
        _ = hover.step(now: 99.97, point: onBoardLink, link: (boardLink, boardAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        let arrival = hover.step(now: 100.0, point: onParserLink, link: (parserLink, parserAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        // Act: the second link's code is asked for at 100.3; then the page scrolls and the link is gone from under the pointer
        let swapped = hover.step(now: 100.3, point: onParserLink, link: (parserLink, parserAnchor), unpinned: (boardFrame, boardLink), pinned: [])
        let afterTheScroll = [100.33, 100.4, 100.7, 100.73].map {
            hover.step(now: $0, point: onParserLink, link: nil, unpinned: (boardFrame, parserLink), pinned: [])
        }
        // Assert
        expect.equal(arrival, .none, "at arrival on the second link")
        expect.equal(swapped, .show(parserLink, anchor: CGRect(x: 1100, y: 400, width: 160, height: 18)), "0.30 s after arrival")
        expect.equal(afterTheScroll, [.none, .none, .none, .closeUnpinned], "0.03 s, 0.10 s, 0.40 s and 0.43 s after the swap, the link gone at the first")
    }

    // Value: protects=a preview that grew over the resting pointer and shrank again (a notice that became code,
    //   a change of the text size) stays 0.40 s after it left the pointer;
    //   fails_when=the rest from before the preview covered the pointer still counts, so the preview closes the
    //   moment it shrinks;
    //   no_claim=how a preview changes its size (codePreviewResized: U64)
    report.test("U67", "a preview that shrinks away from under a resting pointer stays 0.4 seconds more") { expect in
        // Arrange: the pointer rests just under the preview; the taller preview covers that place
        var hover = CodePreviewHover()
        let underThePreview = CGPoint(x: 600, y: 150)
        let taller = CGRect(x: 272, y: 100, width: 720, height: 617)
        // Act
        let steps = [
            hover.step(now: 100.0, point: underThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.2, point: underThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.23, point: underThePreview, link: nil, unpinned: (taller, boardLink), pinned: []),
            hover.step(now: 110.0, point: underThePreview, link: nil, unpinned: (taller, boardLink), pinned: []),
            hover.step(now: 110.03, point: underThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 110.4, point: underThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 110.43, point: underThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .none, .none, .none, .none, .closeUnpinned], "what each tick asked for")
    }

    // Value: protects=C6: a preview that starts to follow the pointer again (its pin was taken off without moving
    //   the pointer) stays 0.40 s from that moment, however long the pointer had rested before;
    //   fails_when=a rest counted for an earlier preview is kept after that preview closed, so the unpinned one
    //   closes at once;
    //   no_claim=who takes the pin off (the pin button: hud-preview-check W17)
    report.test("U68", "a preview that starts to follow the pointer again stays 0.4 seconds, however long the pointer had rested") { expect in
        // Arrange
        var hover = CodePreviewHover()
        // Act: a preview is open and the pointer rests elsewhere; a click closes the preview at 100.23; at 105.0 a
        // pinned preview is unpinned and follows the pointer, which has not moved
        let steps = [
            hover.step(now: 100.0, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.2, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 100.23, point: onEmptyDesktop, link: nil, unpinned: nil, pinned: [boardLink]),
            hover.step(now: 105.0, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 105.37, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
            hover.step(now: 105.4, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: []),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .none, .none, .none, .closeUnpinned], "what each tick asked for")
    }
}

/// U69 and U70: which box of a link the HUD takes from a page's message.
func codeLinkBoxTests(_ report: TestReport) {
    // Value: protects=a real link's box reaches the rules as the page sent it: four numbers in CSS pixels of the
    //   page's view, an edge above or left of the view (a link partly scrolled out) included;
    //   fails_when=the check refuses a negative edge, or changes a number on the way;
    //   no_claim=how the box becomes screen points (Explainer.screenRect, read against the page's own answer by
    //   hud-preview-check W1)
    report.test("U69", "the box of a link in view, or partly scrolled out of it, is taken as the page sent it") { expect in
        // Arrange
        let inView: [NSNumber] = [318.5, 412, 164.25, 18]
        let partlyAboveTheView: [NSNumber] = [24, -7.5, 96, 18]
        // Act
        let taken = [codeLinkPageBox(inView), codeLinkPageBox(partlyAboveTheView)]
        // Assert
        expect.equal(taken, [[318.5, 412, 164.25, 18], [24, -7.5, 96, 18]], "the boxes taken")
    }

    // Value: protects=the HUD while a page's script posts a box of its own making: numbers that no page can hold
    //   are no box, so no preview is placed by them;
    //   fails_when=four finite numbers are a box again ([0, 9e307, 0, 9e307] is taken: its top and its height add
    //   up to more than a CGFloat holds once the web view's box is laid on the screen, and the place worked out
    //   for the preview is not a number), or the limit of a million CSS pixels is dropped;
    //   no_claim=that Explainer.screenRect asks this function before its arithmetic (hud-preview-check W22); what
    //   AppKit does with a window frame that is not a number (an exception, seen by the review in a process of its own)
    report.test("U70", "numbers that no page can hold are no box of a link: beyond a million pixels, infinite, not a number, a negative size, three numbers or text") { expect in
        // Arrange: each position and kind is isolated so a regression in any single bound fails its own row
        let values: [(String, Any?)] = [
            ("a top and a height at the end of the number range", [0, 9e307, 0, 9e307] as [NSNumber]),
            ("left beyond +limit", [1_000_001, 0, 10, 10] as [NSNumber]),
            ("left beyond -limit", [-1_000_001, 0, 10, 10] as [NSNumber]),
            ("top beyond +limit", [0, 1_000_001, 10, 10] as [NSNumber]),
            ("top beyond -limit", [0, -1_000_001, 10, 10] as [NSNumber]),
            ("width beyond +limit", [0, 0, 1_000_001, 10] as [NSNumber]),
            ("height beyond +limit", [0, 0, 10, 1_000_001] as [NSNumber]),
            ("left +infinity", [NSNumber(value: Double.infinity), 0, 10, 10]),
            ("left -infinity", [NSNumber(value: -Double.infinity), 0, 10, 10]),
            ("top +infinity", [0, NSNumber(value: Double.infinity), 10, 10]),
            ("top -infinity", [0, NSNumber(value: -Double.infinity), 10, 10]),
            ("width +infinity", [0, 0, NSNumber(value: Double.infinity), 10]),
            ("width -infinity", [0, 0, NSNumber(value: -Double.infinity), 10]),
            ("height +infinity", [0, 0, 10, NSNumber(value: Double.infinity)]),
            ("height -infinity", [0, 0, 10, NSNumber(value: -Double.infinity)]),
            ("left NaN", [NSNumber(value: Double.nan), 0, 10, 10]),
            ("top NaN", [0, NSNumber(value: Double.nan), 10, 10]),
            ("width NaN", [0, 0, NSNumber(value: Double.nan), 10]),
            ("height NaN", [0, 0, 10, NSNumber(value: Double.nan)]),
            ("a negative width", [0, 0, -1, 10] as [NSNumber]),
            ("a negative height", [0, 0, 10, -1] as [NSNumber]),
            ("three numbers", [0, 0, 10] as [NSNumber]),
            ("text", "0,0,10,10"),
            ("nothing", nil),
        ]
        // Act
        let taken = values.filter { codeLinkPageBox($0.1) != nil }.map { $0.0 }
        let atLimits = [
            codeLinkPageBox([1_000_000, -1_000_000, 1_000_000, 0] as [NSNumber]),
            codeLinkPageBox([-1_000_000, 1_000_000, 0, 1_000_000] as [NSNumber]),
        ]
        // Assert
        expect.equal(taken, [], "values taken as a box")
        expect.equal(atLimits, [[1_000_000, -1_000_000, 1_000_000, 0], [-1_000_000, 1_000_000, 0, 1_000_000]], "boxes at both extreme valid corners")
    }
}

/// U78 to U81: the unpinned preview while a selection drag that began in it is held.
func codePreviewHoldTests(_ report: TestReport) {
    let onParserLink = CGPoint(x: 1180, y: 409)
    let onEmptyDesktop = CGPoint(x: 120, y: 60)
    /// 100 pt left of the preview's left edge (x 272), level with its middle.
    let leftOfThePreview = CGPoint(x: 172, y: 445)

    // Value: protects=issue 12, cause 2 and criterion 3: a reader who drags a selection out of the preview to
    //   make it scroll, and holds the pointer still there, keeps the preview for as long as the button is down;
    //   fails_when=the rest of 0.4 s outside the link and the preview is counted while the button is held, so the
    //   preview and the selection in it close under the drag;
    //   no_claim=that the HUD hands the rule `held` only for a drag the page reported (hud-preview-check W24),
    //   nor how the page scrolls meanwhile (packages/codepreview)
    report.test("U78", "a preview stays while a selection drag that began in it is held, however long the pointer rests outside it") { expect in
        // Arrange
        var hover = CodePreviewHover()
        var asked: [CodePreviewStep] = []
        // Act: 3 s at rest 100 pt left of the preview, a tick every 0.03 s, the button held
        for tick in 0...100 {
            asked.append(hover.step(now: 100.0 + Double(tick) * 0.03, point: leftOfThePreview, link: nil,
                                    unpinned: (boardFrame, boardLink), pinned: [], held: true))
        }
        // Assert
        expect.equal(asked.filter { $0 != .none }, [], "what the ticks asked for other than nothing")
    }

    // Value: protects=issue 12, criterion 4: a drag that crosses or rests on another code link of the explainer
    //   leaves the preview showing the file and rows the selection is made in;
    //   fails_when=the dwell of 0.3 s on a link is counted while the button is held, so the code being selected
    //   is replaced by another file's;
    //   no_claim=what the explainer's page reports about the pointer during a drag (the page's own spec)
    report.test("U79", "while a selection drag is held, a rest of 1 second on another code link shows nothing in its place") { expect in
        // Arrange
        var hover = CodePreviewHover()
        var asked: [CodePreviewStep] = []
        // Act: 1 s on the link to Parser.php, a tick every 0.03 s, the button held
        for tick in 0...33 {
            asked.append(hover.step(now: 100.0 + Double(tick) * 0.03, point: onParserLink, link: (parserLink, parserAnchor),
                                    unpinned: (boardFrame, boardLink), pinned: [], held: true))
        }
        // Assert
        expect.equal(asked.filter { $0 != .none }, [], "what the ticks asked for other than nothing")
    }

    // Value: protects=issue 12, criterion 3: once the button is released outside the preview, the rules run as
    //   before, and the 0.4 s of rest are counted from the release, not from when the pointer came to rest;
    //   fails_when=the rest counted during the hold is kept, so the preview closes at the release, or the hold
    //   leaves the rule waiting for a move that never comes, so the preview never closes;
    //   no_claim=that a release with a selection pins the preview first (pinsOnRelease, U82 and U83)
    report.test("U80", "after the release, a preview the pointer rests outside of closes 0.4 seconds later, not before") { expect in
        // Arrange
        var hover = CodePreviewHover()
        // Act: 2 s held at rest outside the preview, released at 102.0
        let steps = [
            hover.step(now: 100.0, point: leftOfThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: true),
            hover.step(now: 101.0, point: leftOfThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: true),
            hover.step(now: 102.0, point: leftOfThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: true),
            hover.step(now: 102.03, point: leftOfThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: false),
            hover.step(now: 102.4, point: leftOfThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: false),
            hover.step(now: 102.43, point: leftOfThePreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: false),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .none, .none, .none, .closeUnpinned], "what each tick asked for")
    }

    // Value: protects=issue 12, criterion 5: without a held press the preview shows after 0.3 s on a link and
    //   closes 0.4 s after the pointer came to rest elsewhere, as before;
    //   fails_when=`held: false` changes any answer of the rule;
    //   no_claim=the other rows of the rule, which call it without `held` and pass unchanged (U34 to U45, U65 to U68)
    report.test("U81", "without a held press a preview shows after 0.3 seconds on its link and closes 0.4 seconds after the pointer came to rest elsewhere") { expect in
        // Arrange
        var hover = CodePreviewHover()
        // Act
        let steps = [
            hover.step(now: 100.0, point: CGPoint(x: 1190, y: 609), link: (boardLink, boardAnchor), unpinned: nil, pinned: [], held: false),
            hover.step(now: 100.3, point: CGPoint(x: 1190, y: 609), link: (boardLink, boardAnchor), unpinned: nil, pinned: [], held: false),
            hover.step(now: 100.33, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: false),
            hover.step(now: 100.7, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: false),
            hover.step(now: 100.73, point: onEmptyDesktop, link: nil, unpinned: (boardFrame, boardLink), pinned: [], held: false),
        ]
        // Assert
        expect.equal(steps, [.none, .show(boardLink, anchor: CGRect(x: 1100, y: 600, width: 180, height: 18)), .none, .none, .closeUnpinned],
                     "what each tick asked for")
    }
}

/// U82 and U83: whether the release of a selection drag pins the preview.
func codePreviewReleaseTests(_ report: TestReport) {
    // Value: protects=issue 12, design decision 1: a selection dragged out of the preview and let go there is
    //   kept: the preview is pinned, so the selection is still there for Command-C;
    //   fails_when=a release outside with text selected leaves the preview to close 0.4 s later, selection and all;
    //   no_claim=that the HUD asks the rule at the release only, with the page's `selected` (hud-preview-check W24)
    report.test("U82", "a selection drag let go outside the preview with code selected pins the preview") { expect in
        // Arrange: the release 100 pt left of the preview, with text selected
        let inside = false, selectionEmpty = false
        // Act
        let pins = pinsOnRelease(inside: inside, selectionEmpty: selectionEmpty)
        // Assert
        expect.equal(pins, true, "the preview is pinned")
    }

    // Value: protects=issue 12, design decision 1: only that release pins; a release on the preview changes
    //   nothing, and a press that selected nothing does not keep a preview the reader did not ask to keep;
    //   fails_when=every release pins (a click in a preview would pin it), or a release outside with nothing
    //   selected pins;
    //   no_claim=that the preview then closes 0.4 s after the release (U80, hud-preview-check W25)
    report.test("U83", "a release on the preview, or outside it with nothing selected, does not pin the preview") { expect in
        // Arrange: on the preview with text selected, on it with none, and outside it with none
        let releases = [(inside: true, selectionEmpty: false), (inside: true, selectionEmpty: true), (inside: false, selectionEmpty: true)]
        // Act
        let pins = releases.map { pinsOnRelease(inside: $0.inside, selectionEmpty: $0.selectionEmpty) }
        // Assert
        expect.equal(pins, [false, false, false], "pinned: on the preview with code selected, on it with none, outside with none")
    }
}

/// U100 and U101: how long a selection let go outside its preview owns Command-C.
func codePreviewCopyAfterReleaseTests(_ report: TestReport) {
    // Value: protects=issue 12, design decision 1: copying is why a preview is kept when a selection dragged out of
    //   it is let go outside it, so Command-C copies that selection for 10 s after the release though the pointer
    //   is not on the preview;
    //   fails_when=Command-C needs the pointer on the preview right after such a release (it goes to the app in
    //   front), or the ownership ends before 10 s, or lasts past them;
    //   no_claim=that a click, another app coming to the front, another file or a copy ends it sooner (PageSelection,
    //   hud-preview-check W33 and W36)
    report.test("U100", "a selection let go outside its preview owns Command-C from the release until 10 seconds later") { expect in
        // Arrange: the release at 100.0
        let releasedAt: TimeInterval? = 100.0
        // Act: at once, 9.99 s later, 10 s later and 60 s later
        let owns = [100.0, 109.99, 110.0, 160.0].map { ownsCopyAfterRelease(releasedAt: releasedAt, now: $0) }
        // Assert
        expect.equal(owns, [true, true, false, false], "owns Command-C: at once, after 9.99 s, after 10 s, after 60 s")
    }

    // Value: protects=a selection that no release outside kept (one in a preview the pointer is on, one ended by a
    //   click, a copy or another file) owns Command-C only with the pointer on its panel, as before;
    //   fails_when=any selection owns Command-C wherever the pointer is, so the key is taken from the app in front;
    //   no_claim=the pointer's own rule (PageSelection.canCopy)
    report.test("U101", "a selection that no release outside its preview kept does not own Command-C without the pointer") { expect in
        // Arrange
        let releasedAt: TimeInterval? = nil
        // Act
        let owns = [0.0, 100.0].map { ownsCopyAfterRelease(releasedAt: releasedAt, now: $0) }
        // Assert
        expect.equal(owns, [false, false], "owns Command-C, at two times")
    }
}

/// U103 and U104: where a release in a preview's page was let go, as its message says.
func codePreviewReleasePlaceTests(_ report: TestReport) {
    // Value: protects=issue 12, decision from the review of the pull request: the HUD decides whether a release
    //   outside the preview keeps its selection from where the page says the button was let go, in CSS px of the
    //   view, a place outside the view included;
    //   fails_when=the place the page sends is dropped or changed, so the HUD falls back to where the pointer is
    //   when the message arrives (a pointer that crossed the panel's edge meanwhile pins wrongly or not at all);
    //   why_new=the page's end message carried no place before;
    //   seam=none, a pure function of what the message holds;
    //   no_claim=the conversion to a point on screen (the web view's own, as for the code links' boxes:
    //   hud-preview-check W41)
    report.test("U103", "a release's place of two numbers, 100 px left of the view and 47 px down, is taken as it is") { expect in
        // Arrange: what the page's message holds under x and y
        let x: Any? = NSNumber(value: -100), y: Any? = NSNumber(value: 47.5)
        // Act
        let place = codePreviewReleasePlace(x: x, y: y)
        // Assert
        expect.equal(place, CGPoint(x: -100, y: 47.5), "the place")
    }

    // Value: protects=what the page says is data: a place that is missing, not a number, not finite or farther
    //   than a page can hold is no place, and the HUD falls back to where the pointer is;
    //   fails_when=such a place reaches the arithmetic of the panel's frame (an infinite point, an exception from
    //   AppKit) or is read as zero;
    //   why_new=U103 reads a place a page can hold;
    //   seam=none, a pure function;
    //   no_claim=that the HUD then reads the pointer (CodePreviews.released)
    report.test("U104", "a release's place that is missing, not a number, not finite or a million and one px away is no place") { expect in
        // Arrange
        let cases: [(Any?, Any?)] = [
            (nil, NSNumber(value: 47)), (NSNumber(value: 10), "47"), (NSNumber(value: Double.nan), NSNumber(value: 47)),
            (NSNumber(value: Double.infinity), NSNumber(value: 47)), (NSNumber(value: 10), NSNumber(value: 1_000_001)),
        ]
        // Act
        let places = cases.map { codePreviewReleasePlace(x: $0.0, y: $0.1) }
        // Assert
        expect.equal(places, [nil, nil, nil, nil, nil], "the places: no x, a text for y, NaN, infinity, a million and one")
    }
}

/// U105 and U106: whether a release outside a preview may give its selection Command-C.
func codePreviewReleaseTakesCopyTests(_ report: TestReport) {
    // Value: protects=issue 12, decision from the review of the pull request: a release outside a preview gives its
    //   selection Command-C when the reader went nowhere else since the drag began, another app's activation or a
    //   click elsewhere before the press included;
    //   fails_when=any earlier activation or click elsewhere refuses the key, so Command-C after an ordinary drag out
    //   of a preview goes to the app in front;
    //   why_new=the activation that comes after a release ends the ownership (W36); none was weighed before it;
    //   seam=none, a pure function of two moments on the previews' clock;
    //   no_claim=that PageSelection records the moments (hud-preview-check W42)
    report.test("U105", "a release takes Command-C when nothing took the reader elsewhere, or only before the drag began") { expect in
        // Arrange: the drag began at 100.0; nothing elsewhere, or another app came to the front at 99.5
        let began: TimeInterval? = 100.0
        // Act
        let takes = [releaseTakesCopy(dragBeganAt: began, wentElsewhereAt: nil), releaseTakesCopy(dragBeganAt: began, wentElsewhereAt: 99.5)]
        // Assert
        expect.equal(takes, [true, true], "takes Command-C: nothing elsewhere, elsewhere before the drag began")
    }

    // Value: protects=another app that came to the front, or a click that landed outside the panel, after the press
    //   and before the page's release message reached the HUD keeps Command-C where the reader went: the preview
    //   is still pinned, its selection does not take the key;
    //   fails_when=such an activation is lost (it found no release to end yet), and the release then gives the
    //   preview's selection Command-C in the other app for up to 10 s;
    //   why_new=U105 weighs moments before the drag;
    //   seam=none, a pure function;
    //   no_claim=as U105
    report.test("U106", "a release takes no Command-C when the reader went elsewhere at or after the drag's start, or when no start is known") { expect in
        // Arrange: elsewhere at 100.4 and at 100.0 for a drag begun at 100.0; elsewhere at 99.5 with no start reported
        let cases: [(TimeInterval?, TimeInterval?)] = [(100.0, 100.4), (100.0, 100.0), (nil, 99.5)]
        // Act
        let takes = cases.map { releaseTakesCopy(dragBeganAt: $0.0, wentElsewhereAt: $0.1) }
        // Assert
        expect.equal(takes, [false, false, false], "takes Command-C: elsewhere after the start, at the start, with no start known")
    }
}

/// U98 and U99: when a selection drag whose release never reached its page is over.
func codePreviewLostReleaseTests(_ report: TestReport) {
    // Value: protects=a release that reaches the page a moment after the HUD sees the button up (its message on the
    //   way from the page's process) ends the drag the reader's way: it may pin the preview;
    //   fails_when=the HUD ends the drag itself as soon as it sees the button up, or before 0.3 s, so a release
    //   outside with code selected no longer pins the preview;
    //   no_claim=that the HUD then calls the page's dwEndDrag (hud-preview-check W34)
    report.test("U98", "a selection drag the page still reports runs on for 0.29 seconds after the button was seen up") { expect in
        // Arrange: the button was first seen up at 100.0
        let upSince: TimeInterval = 100.0
        // Act: at once, and 0.29 s later
        let lost = [dragReleaseLost(buttonUpSince: upSince, now: 100.0), dragReleaseLost(buttonUpSince: upSince, now: 100.29)]
        // Assert
        expect.equal(lost, [false, false], "the release is lost: at once, after 0.29 s")
    }

    // Value: protects=a selection drag whose release never reached the page (the button let go over another app)
    //   is over 0.3 s after the button is up, whether or not a move with no button held reached the page;
    //   fails_when=the page's drag stays open with no button held (scrolling toward the edge, unless a move with
    //   no button held stopped it) until a blur;
    //   no_claim=that ending it this way pins nothing (only a release does: CodePreviewPanel, hud-preview-check W34)
    report.test("U99", "a selection drag the page still reports is over 0.3 seconds after the button was seen up") { expect in
        // Arrange: the button was first seen up at 100.0
        let upSince: TimeInterval = 100.0
        // Act: 0.3 s later, and 5 s later
        let lost = [dragReleaseLost(buttonUpSince: upSince, now: 100.3), dragReleaseLost(buttonUpSince: upSince, now: 105.0)]
        // Assert
        expect.equal(lost, [true, true], "the release is lost: after 0.3 s, after 5 s")
    }
}

/// U84 to U90, U96, U97 and U102: what the copy button of a preview puts on the clipboard.
func copyTextTests(_ report: TestReport) {
    /// A file of 100 rows, "row 1" to "row 100", with a line break after the last.
    let hundredRows = (1...100).map { "row \($0)" }.joined(separator: "\n") + "\n"

    // Value: protects=issue 13, criterion 1: a press copies exactly the rows the link names, joined by line breaks,
    //   with no row number and no line break after the last;
    //   fails_when=the rows are off by one at either end, a row number or the context rows come along, or a line
    //   break is left at the end;
    //   no_claim=that the clipboard receives it (hud-preview-check W26)
    report.test("U84", "the copy button of a link to rows 10 to 12 of a file of 100 rows copies those three rows and nothing else") { expect in
        // Arrange: the file above, the link's lines
        let lines: ClosedRange<Int>? = 10...12
        // Act
        let copied = copyText(text: hundredRows, lines: lines, isNotice: false)
        // Assert
        expect.equal(copied, "row 10\nrow 11\nrow 12", "the text copied")
    }

    // Value: protects=issue 13, criterion 2: a link that names no lines copies the whole file, byte for byte, its
    //   line ends and its last line break included;
    //   fails_when=the file is cut into rows and joined again (a CRLF file loses its carriage returns, the last
    //   line break is lost), or only the 20 rows the preview opens on are copied;
    //   no_claim=a file of 1 MiB and more (dw keeps none)
    report.test("U85", "the copy button of a link without lines copies the whole file as it is") { expect in
        // Arrange
        let text = "let a = 1\r\n\tlet b = 2\n\nlet c = 3\n"
        // Act
        let copied = copyText(text: text, lines: nil, isNotice: false)
        // Assert
        expect.equal(copied, "let a = 1\r\n\tlet b = 2\n\nlet c = 3\n", "the text copied")
    }

    // Value: protects=issue 13, criterion 3: a preview that shows why there is no code has nothing to copy, so it
    //   has no button;
    //   fails_when=a notice gets a button that copies an empty text or the notice's own words;
    //   no_claim=that the button is then hidden and out of the accessibility tree (hud-preview-check W27)
    report.test("U86", "a preview that shows a notice in place of code has nothing to copy") { expect in
        // Arrange: a notice's empty text, and a text that a notice would never carry
        let empty = "", stray = "row 1\n"
        // Act
        let copied = [copyText(text: empty, lines: 1...1, isNotice: true), copyText(text: stray, lines: nil, isNotice: true)]
        // Assert
        expect.equal(copied, [nil, nil], "the texts copied for a notice")
    }

    // Value: protects=issue 13, criterion 4, first half: linked rows that run past the file's end copy the rows that
    //   exist, 95 to 100 of a file of 100 rows;
    //   fails_when=nothing is copied once the range is longer than the file, or the copy runs out of the file;
    //   no_claim=what the button says (U92)
    report.test("U87", "the copy button of a link to rows 95 to 120 of a file of 100 rows copies rows 95 to 100") { expect in
        // Arrange
        let lines: ClosedRange<Int>? = 95...120
        // Act
        let copied = copyText(text: hundredRows, lines: lines, isNotice: false)
        // Assert
        expect.equal(copied, "row 95\nrow 96\nrow 97\nrow 98\nrow 99\nrow 100", "the text copied")
    }

    // Value: protects=issue 13, criterion 4, second half: a link whose rows all lie past the file's end has nothing
    //   to copy, so it has no button (the preview shows the file's last rows under a note);
    //   fails_when=the button copies the rows in view (the file's last 7) or an empty text;
    //   no_claim=that the button is hidden (hud-preview-check W27)
    report.test("U88", "a link to rows 200 to 210 of a file of 100 rows has nothing to copy") { expect in
        // Arrange
        let lines: ClosedRange<Int>? = 200...210
        // Act
        let copied = copyText(text: hundredRows, lines: lines, isNotice: false)
        // Assert
        expect.equal(copied, nil, "the text copied")
    }

    // Value: protects=issue 13, criterion 5: rows of a file with CRLF line ends are copied without their carriage
    //   returns, the last row too;
    //   fails_when=a row keeps its "\r" (a paste shows ^M or doubled line ends), or rows are cut at Swift's
    //   characters, where a carriage return and its line feed are one and no row is found;
    //   no_claim=a carriage return inside a row, which is no line end and is kept
    report.test("U89", "rows copied from a file with CRLF line ends carry no carriage return") { expect in
        // Arrange
        let text = "let a = 1\r\nlet b = 2\r\nlet c = 3\r\n"
        // Act
        let copied = copyText(text: text, lines: 2...3, isNotice: false)
        // Assert
        expect.equal(copied, "let b = 2\nlet c = 3", "the text copied")
    }

    // Value: protects=the last row of a file with no line break after it is copied, with no line break added;
    //   fails_when=the last row is dropped (taken for the empty row after a final line break) or a line break is
    //   added after it;
    //   why_new=every other copyText test's file ends in a line break; seam=none;
    //   no_claim=a file with no line break at all copied without lines (U85 copies the whole file as it is)
    report.test("U102", "the copy button of a link to the last rows of a file with no final line break copies them, with no line break added") { expect in
        // Arrange: three rows, no line break after the last
        let text = "let a = 1\nlet b = 2\nlet c = 3"
        // Act
        let copied = [copyText(text: text, lines: 3...3, isNotice: false), copyText(text: text, lines: 2...3, isNotice: false)]
        // Assert
        expect.equal(copied, ["let c = 3", "let b = 2\nlet c = 3"], "the texts copied for row 3, and for rows 2 and 3")
    }

    // Value: protects=an empty file has nothing to copy, with or without lines, so its preview has no button;
    //   fails_when=an empty file gets a button that puts nothing on the clipboard;
    //   no_claim=how dw treats an empty file (it keeps none: its index says `empty`, a notice)
    report.test("U90", "an empty file has nothing to copy, with lines or without") { expect in
        // Arrange
        let text = ""
        // Act
        let copied = [copyText(text: text, lines: 1...3, isNotice: false), copyText(text: text, lines: nil, isNotice: false)]
        // Assert
        expect.equal(copied, [nil, nil], "the texts copied, with lines 1 to 3 and without lines")
    }

    // Value: protects=a link to one blank row has nothing to copy, so its preview has no button: a press would
    //   put an empty text on the clipboard and say コピーしました;
    //   fails_when=the empty text of a blank row is copied, with LF or CRLF line ends;
    //   no_claim=that the button is then hidden (CodePreviewPanel.present hides it for nil, as for U86 and U88)
    report.test("U96", "a link to one blank row has nothing to copy, with LF or CRLF line ends") { expect in
        // Arrange: row 2 is blank in both files
        let lf = "let a = 1\n\nlet b = 2\n", crlf = "let a = 1\r\n\r\nlet b = 2\r\n"
        // Act
        let copied = [copyText(text: lf, lines: 2...2, isNotice: false), copyText(text: crlf, lines: 2...2, isNotice: false)]
        // Assert
        expect.equal(copied, [nil, nil], "the texts copied for row 2, LF then CRLF")
    }

    // Value: protects=linked rows that hold only spaces or blank lines, but are not empty, are copied as they are;
    //   fails_when=the copy is trimmed, or rows of spaces or two blank rows count as nothing to copy;
    //   no_claim=whether a reader wants such a copy (the link names those rows)
    report.test("U97", "two blank rows copy one line break, and a row of spaces copies its spaces") { expect in
        // Arrange: rows 2 and 3 are blank in the first file; row 2 holds two spaces in the second
        let blankRows = "let a = 1\n\n\nlet b = 2\n", spaces = "let a = 1\n  \nlet b = 2\n"
        // Act
        let copied = [copyText(text: blankRows, lines: 2...3, isNotice: false), copyText(text: spaces, lines: 2...2, isNotice: false)]
        // Assert
        expect.equal(copied, ["\n", "  "], "the texts copied: rows 2 and 3 of the first file, row 2 of the second")
    }
}

/// U91 to U95: what the copy button says it copies, and what it shows after a press.
func copyFeedbackTests(_ report: TestReport) {
    // Value: protects=issue 13, design decision 1 and criterion 11: the button names the rows it copies, in the
    //   words of the header's lines;
    //   fails_when=the label is a fixed text, lacks the en dash, or names other rows;
    //   no_claim=that the tooltip and the accessibility label carry it (hud-preview-check W26)
    report.test("U91", "the copy button of a link to rows 10 to 12 says L10–12 をコピー, and of rows 68 to 83 L68–83 をコピー") { expect in
        // Arrange
        let short: ClosedRange<Int>? = 10...12, long: ClosedRange<Int>? = 68...83
        // Act
        let labels = [copyLabel(lines: short, fileLines: 100), copyLabel(lines: long, fileLines: 100)]
        // Assert
        expect.equal(labels, ["L10–12 をコピー", "L68–83 をコピー"], "labels")
    }

    // Value: protects=issue 13, criterion 11: a link cut at the file's end names the rows that exist, the ones a
    //   press copies;
    //   fails_when=the label names the link's own range (L95–120), which the clipboard will not hold;
    //   no_claim=what is copied (U87)
    report.test("U92", "the copy button of a link to rows 95 to 120 of a file of 100 rows says L95–100 をコピー") { expect in
        // Arrange
        let lines: ClosedRange<Int>? = 95...120
        // Act
        let label = copyLabel(lines: lines, fileLines: 100)
        // Assert
        expect.equal(label, "L95–100 をコピー", "label")
    }

    // Value: protects=issue 13, criterion 11: a link without lines says that the whole file is copied;
    //   fails_when=it says " をコピー" with no rows, or names the 20 rows in view;
    //   no_claim=what is copied (U85)
    report.test("U93", "the copy button of a link without lines says ファイル全体をコピー") { expect in
        // Arrange
        let lines: ClosedRange<Int>? = nil
        // Act
        let label = copyLabel(lines: lines, fileLines: 100)
        // Assert
        expect.equal(label, "ファイル全体をコピー", "label")
    }

    // Value: protects=issue 13, criterion 6 and design decision 2: after a copy that happened, the button shows a
    //   checkmark and says コピーしました for 1.2 s;
    //   fails_when=the symbol, the words or the time change;
    //   no_claim=that the button shows them and comes back after 1.2 s (IconButton.flash: hud-preview-check W26)
    report.test("U94", "after a copy the button shows a checkmark and says コピーしました for 1.2 seconds") { expect in
        // Arrange: the write to the clipboard reported success
        let wrote = true
        // Act
        let feedback = CopyFeedback(wrote: wrote)
        // Assert
        expect.equal([feedback.symbol, feedback.label], ["checkmark", "コピーしました"], "symbol and label")
        expect.equal(CopyFeedback.seconds, 1.2, "seconds it shows")
    }

    // Value: protects=issue 13, criterion 12 and design decision 2: a write to the clipboard that failed shows no
    //   checkmark but a warning triangle, so the failure can be seen, and the button says コピーできませんでした;
    //   fails_when=a failed copy shows the checkmark, or keeps the button's own symbol (the press looks as if it did
    //   nothing), or says nothing of the failure;
    //   no_claim=the triangle's yellow, and that the panel takes the write's own answer (hud-preview-check W28)
    report.test("U95", "after a copy that failed the button shows a warning triangle and says コピーできませんでした") { expect in
        // Arrange: the write to the clipboard reported failure
        let wrote = false
        // Act
        let feedback = CopyFeedback(wrote: wrote)
        // Assert
        expect.equal([feedback.symbol, feedback.label], ["exclamationmark.triangle", "コピーできませんでした"], "symbol and label")
    }
}
/// U152 to U156: debugger-style values decoded from `codeLink`, preview identity with values, and note-row height.
func codePreviewValuesTests(_ report: TestReport) {
    // Value: protects=issue 16, eng decision 2: valid [row, text] pairs and known source decode intact, while malformed pairs (wrong shape, non-number, boolean, 2^63 overflow, empty text) are dropped without trapping and missing values return empty + nil source;
    //   fails_when=valid pairs are dropped, booleans pass as row 1, Double(Int.max) traps Int(), or empty values return a non-nil source;
    //   no_claim=how WKWebView serializes JavaScript messages
    report.test("U152", "decoding codeLink values keeps valid pairs, drops malformed shapes and 2^63 overflow, and returns nil source when empty") { expect in
        // Arrange
        let raw: [Any] = [
            [NSNumber(value: 112), "cart.items.length = 3"],
            [NSNumber(value: 113), "limit = 50"],
            [NSNumber(value: true), "bool-as-row"],
            [NSNumber(value: 1.5), "fractional-row"],
            [NSNumber(value: Double(Int.max)), "overflow-2-pow-63"],
            [NSNumber(value: Double.infinity), "inf-row"],
            ["not-a-number", "bad"],
            [NSNumber(value: 5), ""],
            [NSNumber(value: 6)],
            "not-a-pair",
        ]
        // Act
        let decoded = parseCodeLinkValues(values: raw, source: "test")
        let empty = parseCodeLinkValues(values: nil, source: "run")
        // Assert
        expect.equal(decoded.values, [112: "cart.items.length = 3", 113: "limit = 50"], "decoded values")
        expect.equal(decoded.source, .test, "decoded source")
        expect.equal(empty.values, [:], "empty values")
        expect.equal(empty.source, nil, "source when no values")
    }

    // Value: protects=issue 16, criterion 19 and eng decision 2: a codeLink message with 600 values, a 300-char text, row 0, and source "x" keeps 500 values, cuts the 300-char text to 200 chars (199 + "…"), drops row 0, and maps unknown source "x" to .example (値：例の値);
    //   fails_when=more than 500 values survive, 300-char text is not truncated to 200, row 0 survives, or source "x" fails to map to 値：例の値;
    //   no_claim=page-side 500-entry limit (tested in packages/codepreview)
    report.test("U153", "a codeLink message with 600 values, a 300-char text, row 0 and source x caps at 500 values, cuts to 200 chars, drops row 0 and labels 値：例の値") { expect in
        // Arrange
        let longText = String(repeating: "a", count: 300)
        var raw: [Any] = [[NSNumber(value: 0), "row-zero"]]
        raw.append([NSNumber(value: 1), longText])
        for row in 2...600 {
            raw.append([NSNumber(value: row), "v\(row)"])
        }
        // Act
        let decoded = parseCodeLinkValues(values: raw, source: "x")
        // Assert
        expect.equal(decoded.values.count, 500, "capped value count")
        expect.equal(decoded.values[0], nil, "row 0 dropped")
        expect.equal(decoded.values[1], String(repeating: "a", count: 199) + "…", "300-char text cut to 200 chars")
        expect.equal(decoded.values[1]?.count, 200, "truncated text length")
        expect.equal(decoded.source, .example, "unknown source falls back to .example")
        expect.equal(decoded.source?.label, "値：例の値", "label for unknown source")
    }

    // Value: protects=issue 16, design decision 2: all three known sources map to their exact Japanese labels;
    //   fails_when=any source label changes wording;
    //   no_claim=rendering in code.html (tested in dwCode.spec.ts)
    report.test("U154", "run, test, and example sources label as 値：実行時の値, 値：テストの値, and 値：例の値") { expect in
        // Arrange & Act
        let labels = [CodeValueSource.run.label, CodeValueSource.test.label, CodeValueSource.example.label]
        // Assert
        expect.equal(labels, ["値：実行時の値", "値：テストの値", "値：例の値"], "source labels")
    }

    // Value: protects=issue 16, criterion 18 and eng decision 3: CodePreviewHover treats two links to the same file and lines with different values or different sources as distinct previews, while identical values+source open no second copy;
    //   fails_when=CodeLink equality ignores values or valueSource so the second page's link opens no preview;
    //   no_claim=real pinned panel list (CodePreviews passes pinned.compactMap(\.link))
    report.test("U155", "with a link pinned, hovering the same lines with different values opens a second preview, while the same values open none") { expect in
        // Arrange
        var hover = CodePreviewHover()
        let first = boardLink.withValues([290: "count = 1"], source: .run)
        let same = boardLink.withValues([290: "count = 1"], source: .run)
        let diffValues = boardLink.withValues([290: "count = 2"], source: .run)
        let diffSource = boardLink.withValues([290: "count = 1"], source: .test)
        let onLink = CGPoint(x: 1190, y: 609)
        // Act: same values as pinned -> none; different values -> show; different source -> show
        _ = hover.step(now: 100.0, point: onLink, link: (same, boardAnchor), unpinned: nil, pinned: [first])
        let stepSame = hover.step(now: 100.3, point: onLink, link: (same, boardAnchor), unpinned: nil, pinned: [first])
        _ = hover.step(now: 101.0, point: onLink, link: (diffValues, boardAnchor), unpinned: nil, pinned: [first])
        let stepDiffValues = hover.step(now: 101.3, point: onLink, link: (diffValues, boardAnchor), unpinned: nil, pinned: [first])
        _ = hover.step(now: 102.0, point: onLink, link: (diffSource, boardAnchor), unpinned: nil, pinned: [first])
        let stepDiffSource = hover.step(now: 102.3, point: onLink, link: (diffSource, boardAnchor), unpinned: nil, pinned: [first])
        // Assert
        expect.equal(stepSame, .none, "identical values already pinned")
        expect.equal(stepDiffValues, .show(diffValues, anchor: boardAnchor), "different values open a new preview")
        expect.equal(stepDiffSource, .show(diffSource, anchor: boardAnchor), "different source opens a new preview")
    }

    // Value: protects=issue 16, design decision 2 and criterion 15: in-range values add the source note row (+1 row = +20 pt at 100% zoom), out-of-range values alone add no note row, and linked lines past file end show the past-end warning note instead of values;
    //   fails_when=values do not add a note row to preview height, past-end values still add a note row, or values override the past-end warning;
    //   no_claim=real NSWindow frame sizing (checked on screen by hud-preview-check)
    report.test("U156", "in-range values add one note row to preview height, past-end values add none, and past-end lines keep the warning note") { expect in
        // Arrange
        let open = 107...118 // 12 rows
        // Act
        let withValues = codePreviewNote(lines: 110...115, fileLines: 150, values: [112: "cart = 3"], source: .test)
        let onlyPastEndValues = codePreviewNote(lines: 110...115, fileLines: 150, values: [999: "past"], source: .test)
        let pastEndLines = codePreviewNote(lines: 200...210, fileLines: 150, values: [10: "ignored"], source: .run)
        let rowsPlain = codePreviewTotalRows(open: open, isNotice: false, hasNote: false)
        let rowsWithValues = codePreviewTotalRows(open: open, isNotice: false, hasNote: withValues != nil)
        let heightPlain = codePreviewHeight(rows: rowsPlain, zoom: 1)
        let heightWithValues = codePreviewHeight(rows: rowsWithValues, zoom: 1)
        // Assert
        expect.equal(withValues?.text, "値：テストの値", "note text for in-range values")
        expect.equal(withValues?.isValues, true, "note is values label")
        expect.equal(onlyPastEndValues == nil, true, "no note when all value rows lie past EOF")
        expect.equal(pastEndLines?.text, "この行はファイルにありません（全 150 行）", "past-end warning wins over values")
        expect.equal(pastEndLines?.isValues, false, "past-end warning is not a values label")
        expect.equal(rowsWithValues - rowsPlain, 1, "extra row count for values note")
        expect.equal(heightWithValues - heightPlain, 20, "extra 20 pt height at 100% zoom")
    }
}

/// U185 to U192: edges of selection drag, request ids, lone carriage returns and clipboard replacement (issue 20).
func codePreviewEdgeTests(_ report: TestReport) {
    let onParserLink = CGPoint(x: 1180, y: 409)

    // Value: protects=issue 20: a selection drag begun in a pinned preview holds hover off so resting 0.3 s on
    //   another code link during the drag does not open a new unpinned preview; once released, 0.3 s opens it;
    //   fails_when=held only blocks hover when an unpinned preview exists, or leaves hover stuck after release;
    //   no_claim=that CodePreviews.tick sets held from pinned panels too (hud/CodePreview.swift)
    report.test("U185", "while a drag in a pinned preview is held, resting 1 second on another code link opens no preview; 0.3 seconds after release it opens") { expect in
        // Arrange: boardLink is pinned and there is no unpinned preview
        var hover = CodePreviewHover()
        var duringHold: [CodePreviewStep] = []
        // Act: 1 s resting on parserLink while held
        for tick in 0...33 {
            duringHold.append(hover.step(now: 100.0 + Double(tick) * 0.03, point: onParserLink,
                                         link: (parserLink, parserAnchor), unpinned: nil, pinned: [boardLink], held: true))
        }
        // Release at 101.03, then dwell 0.3 s on parserLink
        let afterRelease = [
            hover.step(now: 101.03, point: onParserLink, link: (parserLink, parserAnchor), unpinned: nil, pinned: [boardLink], held: false),
            hover.step(now: 101.32, point: onParserLink, link: (parserLink, parserAnchor), unpinned: nil, pinned: [boardLink], held: false),
            hover.step(now: 101.33, point: onParserLink, link: (parserLink, parserAnchor), unpinned: nil, pinned: [boardLink], held: false),
        ]
        // Assert
        expect.equal(duringHold.filter { $0 != .none }, [], "steps while pinned drag is held")
        expect.equal(afterRelease, [.none, .none, .show(parserLink, anchor: parserAnchor)], "steps after release")
    }

    // Value: protects=issue 20: a second press elsewhere inside 0.3 s of a lost release does not reset the wait,
    //   so the old drag still ends at 0.3 s after the button was first seen up even while that press is held;
    //   fails_when=buttonDown == true resets buttonUpSince to nil, keeping the lost drag open indefinitely;
    //   no_claim=that CodePreviewPanel clears dragButtonUpSince on a fresh drag in the same panel
    report.test("U186", "a second press elsewhere inside 0.3 seconds of a lost release does not reset the wait and still ends the drag at 0.3 seconds") { expect in
        // Arrange: button first seen up at 100.0
        var upSince: TimeInterval? = nil
        // Act: up at 100.0, then pressed elsewhere at 100.1 and held through 100.29 and 100.3
        let atUp = stepLostDrag(buttonUpSince: &upSince, buttonDown: false, now: 100.0)
        let afterSecondPress = stepLostDrag(buttonUpSince: &upSince, buttonDown: true, now: 100.1)
        let rememberedSince = upSince
        let beforeExpiry = stepLostDrag(buttonUpSince: &upSince, buttonDown: true, now: 100.29)
        let atExpiry = stepLostDrag(buttonUpSince: &upSince, buttonDown: true, now: 100.3)
        // Assert
        expect.equal([atUp, afterSecondPress, beforeExpiry, atExpiry], [false, false, false, true], "lost drag expiry across a second press")
        expect.equal(rememberedSince, 100.0, "first-seen-up timestamp kept while second press is held")
        expect.equal(upSince, nil, "timestamp cleared once the lost drag expires")
    }

    // Value: protects=issue 20: a drag whose primary button stays down continuously never starts the lost-release
    //   wait and never expires; fails_when=stepLostDrag records a timestamp while buttonDown is true
    report.test("U187", "while the primary button stays down continuously, the lost-release clock never starts") { expect in
        // Arrange
        var upSince: TimeInterval? = nil
        // Act
        let results = [100.0, 100.5, 105.0].map { stepLostDrag(buttonUpSince: &upSince, buttonDown: true, now: $0) }
        // Assert
        expect.equal(results, [false, false, false], "lost drag results while button stayed down")
        expect.equal(upSince, nil, "first-seen-up timestamp remains nil")
    }

    // Value: protects=issue 20: drag and shown message ids accept finite whole NSNumbers and refuse missing,
    //   boolean, fractional, non-finite and string values so stale or malformed messages never match requestID;
    //   fails_when=true matches requestID 1 (NSNumber boolean bridging) or non-integers are truncated
    report.test("U188", "codePreviewMessageID accepts integer NSNumbers and rejects booleans, fractions, strings, non-finite values and nil") { expect in
        // Arrange
        let valid: [Any?] = [NSNumber(value: 0), NSNumber(value: 1), NSNumber(value: 42)]
        let invalid: [Any?] = [nil, NSNumber(value: true), NSNumber(value: false), NSNumber(value: 1.5),
                               NSNumber(value: Double.nan), NSNumber(value: Double.infinity), "1"]
        // Act
        let accepted = valid.map(codePreviewMessageID)
        let rejected = invalid.map(codePreviewMessageID)
        // Assert
        expect.equal(accepted, [0, 1, 42], "accepted integer message ids")
        expect.equal(rejected, [nil, nil, nil, nil, nil, nil, nil], "rejected invalid message ids")
    }

    // Value: protects=issue 20: a lone carriage return at the end of a file's last row (no trailing line feed) is
    //   copied as the page keeps it, while earlier rows ended by CRLF still drop their carriage return;
    //   fails_when=copyText strips trailing \r unconditionally from every row
    report.test("U189", "copyText keeps a lone carriage return at the end of a last row with no line feed, while stripping CRLF on earlier rows") { expect in
        // Arrange: row 1 ends in CRLF, row 2 ends in a lone CR with no LF
        let text = "let a = 1\r\nlet b = 2\r"
        // Act
        let lastOnly = copyText(text: text, lines: 2...2, isNotice: false)
        let both = copyText(text: text, lines: 1...2, isNotice: false)
        // Assert
        expect.equal(lastOnly, "let b = 2\r", "last row with lone CR")
        expect.equal(both, "let a = 1\nlet b = 2\r", "CRLF row followed by lone-CR last row")
    }

    // Value: protects=issue 20: a last row holding only a lone carriage return (no line feed) is non-empty and
    //   gets a copy button returning that carriage return, unlike a blank CRLF row;
    //   fails_when=stripping the lone \r turns the last row empty and returns nil
    report.test("U190", "copyText copies a last row that holds only a lone carriage return, while a blank CRLF row still returns nil") { expect in
        // Arrange
        let loneLast = "let a = 1\n\r"
        let loneOnly = "\r"
        let blankCRLF = "let a = 1\r\n\r\n"
        // Act
        let results = [
            copyText(text: loneLast, lines: 2...2, isNotice: false),
            copyText(text: loneOnly, lines: 1...1, isNotice: false),
            copyText(text: blankCRLF, lines: 2...2, isNotice: false),
        ]
        // Assert
        expect.equal(results, ["\r", "\r", nil], "lone CR last row, single lone CR file, blank CRLF row")
    }

    // Value: protects=issue 20: when preparing the clipboard payload fails, the clipboard is never cleared or
    //   written so existing contents remain intact; fails_when=clear runs before prepare
    report.test("U191", "replaceClipboard does not clear or write when preparing the payload fails") { expect in
        // Arrange
        var clipboard = "existing"
        var cleared = 0
        var writes = 0
        // Act
        let ok = replaceClipboard(
            prepare: { nil as String? },
            snapshot: { clipboard },
            clear: { cleared += 1; clipboard = "" },
            write: { writes += 1; clipboard = $0; return true }
        )
        // Assert
        expect.equal(ok, false, "return value when prepare fails")
        expect.equal([cleared, writes], [0, 0], "clear and write counts")
        expect.equal(clipboard, "existing", "clipboard stays untouched")
    }

    // Value: protects=issue 20: when writing fails after clearing, replaceClipboard restores the pre-clear
    //   snapshot so the clipboard is not left empty; when writing succeeds, the new payload replaces it;
    //   fails_when=a failed write leaves the clipboard empty or a successful write keeps old contents
    report.test("U192", "replaceClipboard restores the previous snapshot if writing fails after clear, and replaces it on success") { expect in
        // Arrange: a failing write attempt followed by a restore
        var clipboard = "before"
        var attempt = 0
        // Act: first call fails its initial write and restores "before"
        let failed = replaceClipboard(
            prepare: { "new code" },
            snapshot: { clipboard.isEmpty ? nil : clipboard },
            clear: { clipboard = "" },
            write: { value in
                attempt += 1
                if attempt == 1 { return false }
                clipboard = value
                return true
            }
        )
        let afterFailure = clipboard
        // Act: second call succeeds
        let succeeded = replaceClipboard(
            prepare: { "new code" },
            snapshot: { clipboard.isEmpty ? nil : clipboard },
            clear: { clipboard = "" },
            write: { value in clipboard = value; return true }
        )
        // Assert
        expect.equal([failed, succeeded], [false, true], "return values for failed then succeeded write")
        expect.equal(afterFailure, "before", "clipboard restored after failed write")
        expect.equal(clipboard, "new code", "clipboard holds new code after successful write")
    }
}

/// U200 to U211: follow-up guards and rules for Code preview (issue #9).
func codePreviewFollowupTests(_ report: TestReport) {
    // Value: protects=rule 4 over a full-width explainer inspects pinned previews (`taken`) and clears them
    //   without covering the link's row before falling back;
    //   fails_when=rule 4 ignores `taken`, stacking the new preview right on top of a pinned preview even when
    //   free space exists in the below/above halves;
    //   no_claim=multi-column placement beside the explainer (U55 to U63)
    report.test("U200", "over a full-width explainer, a new preview clears pinned previews without covering the link row") { expect in
        // Arrange: a full-width explainer where no side has room, link near the middle, and one pinned preview directly below the link
        let wideExplainer = screen
        let link = CGRect(x: 400, y: 540, width: 180, height: 18)
        let size = CGSize(width: 720, height: 184)
        let pinnedBelow = CGRect(x: 10, y: 350, width: 720, height: 184)
        let pinnedBelowAndAbove = [
            CGRect(x: 10, y: 8, width: 720, height: 526),
            CGRect(x: 10, y: 564, width: 720, height: 507),
        ]
        // Act
        let clearedBelow = codePreviewFrame(size: size, link: link, firstLinkedRowOffset: 108, explainer: wideExplainer,
                                            visible: screen, taken: [pinnedBelow], minHeight: 104)
        let noRoomFallback = codePreviewFrame(size: size, link: link, firstLinkedRowOffset: 108, explainer: wideExplainer,
                                              visible: screen, taken: pinnedBelowAndAbove, minHeight: 104)
        // Assert
        expect.equal(clearedBelow.intersects(pinnedBelow), false, "placed preview does not intersect the pinned one")
        expect.equal(clearedBelow.intersects(link), false, "placed preview does not cover the link row")
        expect.equal(screen.contains(clearedBelow), true, "placed preview stays inside visible screen")
        expect.equal(clearedBelow.height, 184, "keeps full height when room exists below the pinned preview")
        expect.equal(noRoomFallback.intersects(link), false, "fallback still keeps the link row uncovered")
        expect.equal(screen.contains(noRoomFallback), true, "fallback stays inside visible screen")
    }

    // Value: protects=CodePreviewPanel.place against non-finite, non-positive, or out-of-range frames that would
    //   raise an AppKit NSWindow exception;
    //   fails_when=NaN, Infinity, zero/negative dimensions, or huge coordinates are accepted;
    //   no_claim=which screen the panel lands on
    report.test("U201", "isValidPanelFrame accepts finite positive frames inside the bounds and rejects NaN, Infinity, non-positive sizes, and huge coordinates") { expect in
        // Arrange
        let frames: [(String, CGRect)] = [
            ("valid normal", CGRect(x: 100, y: 200, width: 720, height: 544)),
            ("valid negative origin (second screen)", CGRect(x: -1440, y: -200, width: 360, height: 84)),
            ("zero width", CGRect(x: 10, y: 10, width: 0, height: 100)),
            ("negative height", CGRect(x: 10, y: 10, width: 100, height: -1)),
            ("NaN origin", CGRect(x: CGFloat.nan, y: 10, width: 100, height: 100)),
            ("infinite width", CGRect(x: 10, y: 10, width: CGFloat.infinity, height: 100)),
            ("origin beyond limit", CGRect(x: 1_000_001, y: 10, width: 100, height: 100)),
            ("height beyond limit", CGRect(x: 10, y: 10, width: 100, height: 1_000_001)),
        ]
        // Act
        let results = frames.map { isValidPanelFrame($0.1) }
        // Assert
        expect.equal(results, [true, true, false, false, false, false, false, false], "valid panel frames")
    }

    // Value: protects=navigation gates for CodePreviewPanel (only exact code.html) and Explainer (only the 6
    //   allowed external schemes);
    //   fails_when=code preview navigates to another local file or remote URL, or Explainer opens file:/javascript:/data:;
    //   no_claim=how NSWorkspace opens an allowed URL
    report.test("U202", "isAllowedCodePreviewURL allows only code.html and isAllowedExplainerExternalScheme allows only the six browser/IDE schemes") { expect in
        // Arrange
        let codePage = "/tmp/dw-state/explain/code.html"
        let urls = [
            URL(fileURLWithPath: "/tmp/dw-state/explain/code.html"),
            URL(fileURLWithPath: "/tmp/dw-state/explain/./code.html"),
            URL(fileURLWithPath: "/tmp/dw-state/explain/page-1.html"),
            URL(fileURLWithPath: "/tmp/dw-state/settings.json"),
            URL(string: "https://github.com/acme/shop")!,
        ]
        let schemes: [String?] = ["http", "HTTPS", "phpstorm", "JetBrains", "vscode", "cursor", "file", "javascript", "data", "mailto", nil]
        // Act
        let allowedURLs = urls.map { isAllowedCodePreviewURL($0, codePagePath: codePage) }
        let allowedSchemes = schemes.map(isAllowedExplainerExternalScheme)
        // Assert
        expect.equal(allowedURLs, [true, true, false, false, false], "allowed code preview URLs")
        expect.equal(allowedSchemes, [true, true, true, true, true, true, false, false, false, false, false], "allowed explainer external schemes")
    }

    // Value: protects=a crashing WKWebView content process cannot reload infinitely;
    //   fails_when=the reload cap of 2 per request is removed or off by one;
    //   no_claim=WebKit firing webViewWebContentProcessDidTerminate
    report.test("U203", "shouldReloadAfterTermination allows at most 2 reloads per request") { expect in
        // Arrange
        let counts = [0, 1, 2, 3, 4]
        // Act
        let reloads = counts.map { shouldReloadAfterTermination(count: $0) }
        // Assert
        expect.equal(reloads, [false, true, true, false, false], "reload allowed for termination counts 0..4")
    }

    // Value: protects=an unpinned preview covered by another app's window does not stay open forever just because
    //   the pointer lies inside its hidden rectangle;
    //   fails_when=isCovered is ignored and the pointer over the covering window still counts as on the preview;
    //   no_claim=CGWindowListCopyWindowInfo ordering on screen
    report.test("U204", "an unpinned preview covered by another window closes 0.4 seconds after the pointer rests over it") { expect in
        // Arrange: pointer rests inside boardFrame, but another window covers it
        var hover = CodePreviewHover()
        let onTheCoveredPreview = CGPoint(x: 600, y: 400)
        // Act
        let steps = [
            hover.step(now: 100.0, point: onTheCoveredPreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], isCovered: true),
            hover.step(now: 100.37, point: onTheCoveredPreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], isCovered: true),
            hover.step(now: 100.4, point: onTheCoveredPreview, link: nil, unpinned: (boardFrame, boardLink), pinned: [], isCovered: true),
        ]
        // Assert
        expect.equal(steps, [.none, .none, .closeUnpinned], "covered preview closes after 0.4 s rest")
    }

    // Value: protects=releasing a drag selection outside an unpinned preview never silently closes a file the
    //   reader explicitly pinned (issue #9 comment 2 #1);
    //   fails_when=fromRelease: true evicts the oldest pin past 4, or explicit pin stops capping at 4;
    //   no_claim=pin array ordering inside CodePreviews
    report.test("U205", "shouldEvictOldestPin evicts past 4 for explicit pins but never for a selection release") { expect in
        // Arrange
        let cases: [(Int, Bool)] = [(4, false), (5, false), (4, true), (5, true), (6, true)]
        // Act
        let evict = cases.map { shouldEvictOldestPin(pinnedCount: $0.0, fromRelease: $0.1) }
        // Assert
        expect.equal(evict, [false, true, false, false, false], "evict oldest pin for explicit (4, 5) and release (4, 5, 6)")
    }

    // Value: protects=when code is selected inside a preview, the copy button tooltip clarifies that pressing it
    //   copies the link range rather than the selection (issue #9 comment 2 #2);
    //   fails_when=the tooltip stays identical while text is selected or adds suffix to an empty label;
    //   no_claim=Command-C copying the selection
    report.test("U206", "copyToolTip clarifies that the button copies the link range when text is selected") { expect in
        // Arrange
        let base = "L10–12 をコピー"
        // Act
        let tips = [
            copyToolTip(baseLabel: base, hasSelection: false),
            copyToolTip(baseLabel: base, hasSelection: true),
            copyToolTip(baseLabel: "", hasSelection: true),
        ]
        // Assert
        expect.equal(tips, ["L10–12 をコピー", "L10–12 をコピー（選択部分ではなくリンク範囲）", ""], "copy button tooltips")
    }

    // Value: protects=a late 60 ms debounced selection report arriving after the reader clicked outside the panel
    //   cannot reclaim Command-C ownership (issue #9 comment 3 #4);
    //   fails_when=selectionUpdateIsCurrent returns true when clickedOutsideSinceInteraction is true;
    //   no_claim=WKWebView debounce timing
    report.test("U207", "selectionUpdateIsCurrent rejects a late selection report after clicking outside the panel") { expect in
        // Arrange / Act
        let results = [
            selectionUpdateIsCurrent(reported: "let x = 1", previous: "", wasCurrent: false, clickedOutsideSinceInteraction: true),
            selectionUpdateIsCurrent(reported: "let x = 1", previous: "", wasCurrent: false, clickedOutsideSinceInteraction: false),
            selectionUpdateIsCurrent(reported: "", previous: "let x = 1", wasCurrent: true, clickedOutsideSinceInteraction: false),
        ]
        // Assert
        expect.equal(results, [false, true, false], "selection update current flags")
    }

    // Value: protects=Explainer rendered-report handler against non-JSON JS payloads (NaN, Infinity, Date) that
    //   would otherwise throw an uncatchable Objective-C NSInvalidArgumentException;
    //   fails_when=non-finite numbers or unexpected values crash JSONSerialization or drop valid fields;
    //   no_claim=dw reading rendered.json
    report.test("U208", "sanitizeRenderedReport strips non-JSON values and preserves valid page, diagrams, errors, and buildId") { expect in
        // Arrange
        let dirty: [String: Any] = [
            "type": "rendered",
            "page": Double.nan,
            "diagrams": Double.infinity,
            "errors": ["bad mermaid", 42, Date()],
            "extra": Date(),
        ]
        let clean: [String: Any] = [
            "type": "rendered",
            "page": 3,
            "diagrams": 2,
            "errors": ["warn"],
            "buildId": "b-42",
        ]
        let overflowAndBool: [String: Any] = [
            "type": "rendered",
            "page": 1e20,
            "diagrams": NSNumber(value: true),
            "errors": [],
        ]
        let maxDouble: [String: Any] = [
            "type": "rendered",
            "page": Double.greatestFiniteMagnitude,
            "diagrams": -1e20,
            "errors": [],
        ]
        // Act
        let dirtyData = sanitizeRenderedReport(dirty)
        let cleanData = sanitizeRenderedReport(clean)
        let overflowData = sanitizeRenderedReport(overflowAndBool)
        let maxDoubleData = sanitizeRenderedReport(maxDouble)
        let dirtyObj = dirtyData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let cleanObj = cleanData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let overflowObj = overflowData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let maxDoubleObj = maxDoubleData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        // Assert
        expect.equal(dirtyObj?["page"] as? Int, 0, "NaN page falls back to 0")
        expect.equal(dirtyObj?["diagrams"] as? Int, 0, "Infinity diagrams falls back to 0")
        expect.equal(dirtyObj?["errors"] as? [String], ["bad mermaid"], "non-string errors dropped")
        expect.equal(dirtyObj?["extra"] == nil, true, "extra non-JSON key omitted")
        expect.equal(cleanObj?["page"] as? Int, 3, "valid page preserved")
        expect.equal(cleanObj?["diagrams"] as? Int, 2, "valid diagrams preserved")
        expect.equal(cleanObj?["errors"] as? [String], ["warn"], "valid errors preserved")
        expect.equal(cleanObj?["buildId"] as? String, "b-42", "buildId preserved")
        expect.equal(overflowObj?["page"] as? Int, 0, "1e20 page falls back to 0 without trapping")
        expect.equal(overflowObj?["diagrams"] as? Int, 0, "boolean true diagrams is rejected and falls back to 0")
        expect.equal(maxDoubleObj?["page"] as? Int, 0, "greatestFiniteMagnitude falls back to 0 without trapping")
        expect.equal(maxDoubleObj?["diagrams"] as? Int, 0, "negative out-of-range double falls back to 0")
    }

    // Value: protects=HUD file reads of index.json and cached code files against symlinks, directories, FIFOs,
    //   and files over the size limit;
    //   fails_when=readPlainFile follows a symlink, blocks on a FIFO, or accepts a file exceeding maxBytes;
    //   no_claim=permissions of the state directory itself
    report.test("U209", "readPlainFile reads regular files within maxBytes and refuses symlinks, directories, FIFOs, and oversized files") { expect in
        // Arrange
        let fm = FileManager.default
        let dir = NSTemporaryDirectory() + "dw-u209-\(UUID().uuidString)"
        try? fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(atPath: dir) }
        let regular = "\(dir)/ok.txt"
        let big = "\(dir)/big.txt"
        let link = "\(dir)/link.txt"
        let fifo = "\(dir)/pipe.fifo"
        let missing = "\(dir)/missing.txt"
        try? "hello\n".write(toFile: regular, atomically: true, encoding: .utf8)
        try? String(repeating: "a", count: 32).write(toFile: big, atomically: true, encoding: .utf8)
        try? fm.createSymbolicLink(atPath: link, withDestinationPath: regular)
        _ = mkfifo(fifo, 0o600)
        // Act
        let readOk = readPlainFile(atPath: regular, maxBytes: 16).flatMap { String(data: $0, encoding: .utf8) }
        let readBig = readPlainFile(atPath: big, maxBytes: 16)
        let readLink = readPlainFile(atPath: link, maxBytes: 16)
        let readDir = readPlainFile(atPath: dir, maxBytes: 16)
        let readFifo = readPlainFile(atPath: fifo, maxBytes: 16)
        let readMissing = readPlainFile(atPath: missing, maxBytes: 16)
        // Assert
        expect.equal(readOk, "hello\n", "regular file within maxBytes")
        expect.equal([readBig == nil, readLink == nil, readDir == nil, readFifo == nil, readMissing == nil],
                     [true, true, true, true, true],
                     "oversized, symlink, directory, FIFO, and missing files all return nil")
    }

    // Value: protects=Code previews mask literal secret shapes (aligned with hooks/secrets.ts) while keeping exact
    //   line counts so linked line numbers never shift and normal code/placeholders remain untouched;
    //   fails_when=any major secret family leaks unmasked, a multi-line private key collapses lines, or normal
    //   code / pagination tokens / placeholder references get mangled;
    //   no_claim=every exotic provider token not covered by hooks/secrets.ts
    report.test("U210", "maskCodeSecrets masks secret shapes while preserving line count and normal code") { expect in
        // Arrange: assemble fake credentials at run time (like hooks/secrets.test.ts) so secret scanners do not flag this public test file
        let beginKey = ["-----BEGIN", "RSA PRIVATE", "KEY-----"].joined(separator: " ")
        let endKey = ["-----END", "RSA PRIVATE", "KEY-----"].joined(separator: " ")
        let jwtSample = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "abc123def456ghi"].joined(separator: ".")
        let ghSample = ["ghp", "1234567890abcdefghijklmnop"].joined(separator: "_")
        let oaiSample = ["sk", "proj", "abc123def456ghi789jkl012"].joined(separator: "-")
        let awsSample = ["AKIA", "1234567890ABCDEF"].joined()
        let hookSample = ["https://hooks.slack.com/services", "T12345678", "B12345678", "abcdefghijklmnopqrstuvwx"].joined(separator: "/")
        let dbSample = ["postgres", "://admin:", "SuperSecret99", "@", "db.example.com/app"].joined()
        let envSample = ["API_KEY", "secretValue12345"].joined(separator: "=")
        let privateKey = [
            "const key = `",
            beginKey,
            "MIIEpAIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhgw",
            "secondLineOfKeyData1234567890abcdefghijklmnopqrstuvwx",
            endKey,
            "`",
        ].joined(separator: "\n")
        let secrets = [
            "Authorization: Bearer abc123DEF456ghi789",
            "const jwt = '\(jwtSample)'",
            "const gh = '\(ghSample)'",
            "const oai = '\(oaiSample)'",
            "const aws = '\(awsSample)'",
            "const hook = '\(hookSample)'",
            "const db = '\(dbSample)'",
            envSample,
            "{\"client_secret\": \"mySecretVal987654\"}",
        ].joined(separator: "\n")
        let truncatedTrailingNewline = "\(beginKey)\nMIIEpAIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhgw\n"
        let truncatedWithCodeAfter = truncatedTrailingNewline + "const after = \"hi\";\n"
        let safe = [
            "const next = 'https://api.example.com/list?page_token=abc123def456ghi789'",
            "API_KEY=$MY_ENV_VAR",
            "export const row = (x: number) => x + 1",
        ].joined(separator: "\n")
        // Act
        let maskedKey = maskCodeSecrets(privateKey)
        let maskedTruncated = maskCodeSecrets(truncatedTrailingNewline)
        let maskedTruncatedAfter = maskCodeSecrets(truncatedWithCodeAfter)
        let maskedSecrets = maskCodeSecrets(secrets)
        let maskedSafe = maskCodeSecrets(safe)
        // Assert
        expect.equal(codeLineCount(maskedKey), codeLineCount(privateKey), "multi-line private key keeps exact line count")
        expect.equal(maskedKey.contains("MIIEpAIBAA"), false, "private key body removed")
        expect.equal(maskedKey.contains(beginKey), true, "private key begin header kept")
        expect.equal(maskedKey.contains(endKey), true, "private key end footer kept")
        expect.equal(codeLineCount(maskedTruncated), 2, "2-line truncated key ending in newline stays 2 lines")
        expect.equal(maskedTruncated, "\(beginKey)•••\n•••\n", "no mask emitted after trailing newline")
        expect.equal(codeLineCount(maskedTruncatedAfter), 3, "truncated key followed by code keeps 3 lines")
        expect.equal(maskedTruncatedAfter, "\(beginKey)•••\n•••\nconst after = \"hi\";\n", "following code line is untouched")
        expect.equal(maskedSecrets.contains("abc123DEF456ghi789"), false, "Bearer token masked")
        expect.equal(maskedSecrets.contains("eyJzdWIi"), false, "JWT masked")
        expect.equal(maskedSecrets.contains("1234567890abcdefghijklmnop"), false, "GitHub PAT masked")
        expect.equal(maskedSecrets.contains("abc123def456ghi789jkl012"), false, "OpenAI key masked")
        expect.equal(maskedSecrets.contains("1234567890ABCDEF"), false, "AWS key masked")
        expect.equal(maskedSecrets.contains("abcdefghijklmnopqrstuvwx"), false, "Slack webhook masked")
        expect.equal(maskedSecrets.contains("SuperSecret99"), false, "DB password masked")
        expect.equal(maskedSecrets.contains("secretValue12345"), false, "env API_KEY masked")
        expect.equal(maskedSecrets.contains("mySecretVal987654"), false, "JSON secret masked")
        expect.equal(codeLineCount(maskedSecrets), codeLineCount(secrets), "secret masking keeps exact line count")
        expect.equal(maskedSafe, safe, "pagination token, env reference, and normal code stay unchanged")
    }

    // Value: protects=the 20,000-row DOM cap notice matches CodePreviewLayout.maxRows;
    //   fails_when=maxRows changes silently or tooManyRows drops the file line count or cap;
    //   no_claim=code.html's own MAX_DISPLAY_ROWS fallback (packages/codepreview dwCode.spec)
    report.test("U211", "CodePreviewNotice.tooManyRows reports both total lines and the 20,000-row limit") { expect in
        // Arrange / Act
        let maxRows = CodePreviewLayout.maxRows
        let notice = CodePreviewNotice.tooManyRows(fileLines: 25_000)
        // Assert
        expect.equal(maxRows, 20_000, "maximum rows drawn in a preview")
        expect.equal(notice, "行数が多いため表示しません（全 25000 行・上限 20000 行）", "tooManyRows notice text")
    }
}
