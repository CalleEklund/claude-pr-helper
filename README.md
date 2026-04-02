# Claude PR Helper

Chrome extension that extracts inline review comments from GitHub pull requests into a structured format you can paste into Claude Code for analysis.

## What it extracts

For each review comment on a PR:
- **File path** the comment is on
- **Code changes** (diff context) around the comment
- **Comment text** (cleaned of GitHub UI noise)

The output is formatted as markdown, grouped by file, with a prompt at the end asking Claude to summarize and assess the feedback.

## Install

1. Clone or download this repo
2. Open `chrome://extensions/` in Chrome
3. Enable **Developer mode** (top right toggle)
4. Click **Load unpacked** and select the `claude-pr-helper` folder

## Usage

1. Navigate to any GitHub pull request page
2. Click the purple **Extract PR Comments** button in the bottom-right corner
3. A panel opens showing how many comments were found
4. Click **Copy to Clipboard** to copy the structured output
5. Paste into Claude Code

Use the **Preview** button to inspect the output before copying.
