(() => {
  "use strict";

  // --- Extraction Logic ---

  function getPRMetadata() {
    const titleEl = document.querySelector(".gh-header-title .js-issue-title");
    const title = titleEl ? titleEl.textContent.trim() : "";
    const url = window.location.href;
    const match = url.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/);
    return {
      title,
      repo: match ? match[1] : "",
      number: match ? match[2] : "",
      url,
    };
  }

  function extractReviewComments() {
    const comments = [];

    // Review comments (inline on diffs) — both "Files changed" tab and conversation tab
    document.querySelectorAll(".review-comment, .timeline-comment-group .review-comment").forEach((el) => {
      const comment = extractSingleReviewComment(el);
      if (comment) comments.push(comment);
    });

    // Also grab from the newer GitHub UI structure (diff comments)
    document.querySelectorAll("[data-line-comment]").forEach((el) => {
      const comment = extractSingleReviewComment(el);
      if (comment) comments.push(comment);
    });

    // Inline comments shown in the "Conversation" tab as part of review threads
    document.querySelectorAll(".js-resolvable-timeline-thread-container").forEach((container) => {
      const thread = extractThreadComments(container);
      if (thread) comments.push(thread);
    });

    return deduplicateComments(comments);
  }

  function cleanBodyText(el) {
    // Clone so we don't mutate the DOM
    const clone = el.cloneNode(true);
    // Remove all GitHub UI noise: suggestion forms, buttons, dropdowns, toolbars
    clone.querySelectorAll(
      ".js-suggested-changes-contents, .js-commit-suggestion, " +
      ".suggested-changes-container, .js-toggle-suggestion-batch, " +
      "button, form, details, .dropdown, .js-comment-edit-button, " +
      ".comment-actions, .review-comment-contents > .d-flex, " +
      ".timeline-comment-actions, .minimized-comment, " +
      "[data-suggestion-button], .js-apply-suggestion, " +
      ".btn, .BtnGroup, .js-suggestion-batch-btn"
    ).forEach((n) => n.remove());
    // Collapse whitespace: trim lines, remove blanks, single-space
    return clone.textContent
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .join("\n")
      .trim();
  }

  function extractSingleReviewComment(el) {
    // Find the file path from the closest diff container
    const diffContainer = el.closest(".file, [data-tagsearch-path]");
    const filePath = diffContainer
      ? diffContainer.getAttribute("data-tagsearch-path") ||
        diffContainer.querySelector(".file-header")?.getAttribute("data-path") ||
        diffContainer.querySelector("[title]")?.getAttribute("title") ||
        ""
      : "";

    // Get the comment body (cleaned of UI noise)
    const bodyEl = el.querySelector(".comment-body, .review-comment-contents .markdown-body");
    const body = bodyEl ? cleanBodyText(bodyEl) : "";
    if (!body) return null;

    // Get the diff hunk / code context
    const diffHunk = extractDiffContext(el);

    return { filePath, body, diffHunk, type: "inline" };
  }

  function extractThreadComments(container) {
    // Get file path from the thread header
    const pathEl = container.querySelector(".file-header [title], a[title][href*='#diff']");
    let filePath = "";
    if (pathEl) {
      filePath = pathEl.getAttribute("title") || pathEl.textContent.trim();
    }

    // Fall back: look at the "commented on" link
    if (!filePath) {
      const linkEl = container.querySelector("a[href*='#diff-']");
      if (linkEl) filePath = linkEl.textContent.trim();
    }

    // Collect all comments in the thread
    const threadComments = [];
    container.querySelectorAll(".review-comment").forEach((el) => {
      const bodyEl = el.querySelector(".comment-body, .markdown-body");
      const body = bodyEl ? cleanBodyText(bodyEl) : "";
      if (body) threadComments.push({ body });
    });

    if (threadComments.length === 0) return null;

    // Get diff context
    const diffHunk = extractDiffContext(container);

    return {
      filePath,
      body: threadComments.map((c) => c.body).join("\n\n"),
      diffHunk,
      type: "thread",
    };
  }

  function extractDiffContext(el) {
    const codeLines = [];

    // Strategy 1: Walk backwards from the comment's row in the diff table
    const row = el.closest("tr");
    if (row) {
      let current = row.previousElementSibling;
      const before = [];
      let count = 0;
      while (current && count < 20) {
        const code = current.querySelector(".blob-code");
        if (code) {
          const prefix = getLineDiffPrefix(current);
          before.unshift(prefix + code.textContent);
        }
        current = current.previousElementSibling;
        count++;
      }
      codeLines.push(...before);
    }

    // Strategy 2: Look at the tbody/tr siblings above the comment container
    if (codeLines.length === 0) {
      // Comments sit inside a td that spans the row, or inside a separate tbody.
      // Walk up to find the comment's container element, then look at preceding siblings.
      const commentHolder =
        el.closest(".comment-holder") ||
        el.closest(".inline-comment-form-container") ||
        el.closest(".js-resolvable-timeline-thread-container") ||
        el.closest("tr.inline-comments");

      if (commentHolder) {
        // Preceding tbody or tr elements contain the diff lines
        let sibling = commentHolder.previousElementSibling;
        const collected = [];
        let count = 0;
        while (sibling && count < 30) {
          // If it's a tbody, collect all its rows
          if (sibling.tagName === "TBODY" || sibling.tagName === "TR") {
            const rows = sibling.tagName === "TBODY" ? sibling.querySelectorAll("tr") : [sibling];
            rows.forEach((tr) => {
              const code = tr.querySelector(".blob-code");
              if (code) {
                const prefix = getLineDiffPrefix(tr);
                collected.push(prefix + code.textContent);
              }
            });
          }
          sibling = sibling.previousElementSibling;
          count++;
        }
        // collected is in reverse order since we walked backwards
        codeLines.push(...collected);
      }
    }

    // Strategy 3: If we're inside a thread on the Conversation tab,
    // look for the snippet element GitHub renders with the code context
    if (codeLines.length === 0) {
      const threadContainer =
        el.closest(".js-resolvable-timeline-thread-container") ||
        el.closest(".timeline-comment-group");
      if (threadContainer) {
        const table = threadContainer.querySelector("table.diff-table, .js-diff-table");
        if (table) {
          table.querySelectorAll("tr").forEach((tr) => {
            const code = tr.querySelector(".blob-code");
            if (code) {
              const prefix = getLineDiffPrefix(tr);
              codeLines.push(prefix + code.textContent);
            }
          });
        }
      }
    }

    // Take the last 20 lines max to keep context focused
    return codeLines.slice(-20).join("\n");
  }

  function getLineDiffPrefix(trElement) {
    // Check the row or its cells for addition/deletion markers
    const classes = trElement.className + " " +
      Array.from(trElement.querySelectorAll(".blob-code")).map((c) => c.className).join(" ");
    if (classes.includes("addition")) return "+";
    if (classes.includes("deletion")) return "-";
    return " ";
  }

  function extractGeneralComments() {
    const comments = [];
    // The first .timeline-comment on the page is always the PR description — skip it
    const allTimelineComments = document.querySelectorAll(".timeline-comment");
    const firstComment = allTimelineComments[0] || null;

    allTimelineComments.forEach((el) => {
      // Skip the PR description (first comment + various container checks)
      if (el === firstComment) return;
      if (el.closest(".js-discussion")) return;
      if (el.closest(".js-quote-selection-container")) return;
      if (el.id && el.id.startsWith("issue-")) return;
      // Skip inline review comments
      if (el.closest(".js-resolvable-timeline-thread-container")) return;

      const bodyEl = el.querySelector(".comment-body, .markdown-body");
      const body = bodyEl ? bodyEl.textContent.trim() : "";
      if (!body) return;

      comments.push({ filePath: "", body, diffHunk: "", type: "general" });
    });
    return comments;
  }


  function deduplicateComments(comments) {
    const seen = new Set();
    return comments.filter((c) => {
      const key = `${c.filePath}::${c.body.slice(0, 100)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // --- Formatting ---

  function formatForClaude(pr, inlineComments) {
    const lines = [];

    lines.push(`# PR Review Comments: ${pr.repo}#${pr.number}`);
    lines.push(`**${pr.title}**`);
    lines.push(`URL: ${pr.url}`);
    lines.push("");

    if (inlineComments.length > 0) {
      // Group by file
      const byFile = {};
      inlineComments.forEach((c) => {
        const key = c.filePath || "(no file)";
        if (!byFile[key]) byFile[key] = [];
        byFile[key].push(c);
      });

      Object.entries(byFile).forEach(([file, fileComments]) => {
        lines.push(`## File: \`${file}\``);
        lines.push("");

        fileComments.forEach((c, i) => {
          if (c.diffHunk) {
            lines.push("**Code changes:**");
            lines.push("```diff");
            lines.push(c.diffHunk);
            lines.push("```");
          }

          lines.push("**Comment:**");
          lines.push(c.body);
          lines.push("");
          if (i < fileComments.length - 1) lines.push("---");
          lines.push("");
        });
      });
    }

    lines.push("---");
    lines.push(
      "Please review these PR comments and summarize: (1) what changes are being requested, (2) which are blocking vs. suggestions, (3) any patterns or themes across the feedback. If code changes are included, assess whether the comments are valid."
    );

    return lines.join("\n");
  }

  // --- UI ---

  function createUI() {
    // Floating button
    const btn = document.createElement("button");
    btn.id = "claude-pr-helper-btn";
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg> Extract PR Comments`;
    document.body.appendChild(btn);

    // Panel
    const panel = document.createElement("div");
    panel.id = "claude-pr-helper-panel";
    document.body.appendChild(panel);

    btn.addEventListener("click", () => {
      const isVisible = panel.classList.contains("visible");
      if (isVisible) {
        panel.classList.remove("visible");
        return;
      }
      runExtraction(panel, btn);
    });
  }

  function runExtraction(panel, btn) {
    const pr = getPRMetadata();
    const inlineComments = extractReviewComments();

    const output = formatForClaude(pr, inlineComments);

    panel.innerHTML = `
      <h3>Claude PR Helper</h3>
      <div class="stats">
        Found ${inlineComments.length} comment${inlineComments.length !== 1 ? "s" : ""}
      </div>
      <div class="actions">
        <button id="claude-pr-copy">Copy to Clipboard</button>
        <button id="claude-pr-preview-toggle" class="secondary">Preview</button>
      </div>
      <div class="preview" style="display:none">${escapeHtml(output)}</div>
    `;

    panel.classList.add("visible");

    panel.querySelector("#claude-pr-copy").addEventListener("click", () => {
      navigator.clipboard.writeText(output).then(() => {
        btn.classList.add("copied");
        btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg> Copied!`;
        setTimeout(() => {
          btn.classList.remove("copied");
          btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg> Extract PR Comments`;
        }, 2000);
      });
    });

    panel.querySelector("#claude-pr-preview-toggle").addEventListener("click", () => {
      const preview = panel.querySelector(".preview");
      const isHidden = preview.style.display === "none";
      preview.style.display = isHidden ? "block" : "none";
    });
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // --- Init ---

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", createUI);
  } else {
    createUI();
  }
})();
