import { populatedHistory, settingsDiagnostics } from "../fixtures/snapshots";
import { expect, settle, test } from "../support/app";
import {
  expectFullyVisible,
  expectInside,
  expectNoHorizontalOverflow,
  expectNoOverlap,
  expectScrollsVertically,
  expectWithinWidth,
  restPointer,
} from "../support/layout";

/* Scenario D: the two screens that replace the conversation, History and Settings. */

test.describe("History", () => {
  test("the palette keeps long titles, badges and actions inside each row", async ({ visual }) => {
    const page = await visual.openPanel(populatedHistory());
    const toggle = page.getByRole("button", { name: "History", exact: true });
    await toggle.click();
    await restPointer(page);

    const history = page.getByRole("region", { name: "Conversation history" });
    const rows = history.locator(".history-day").getByRole("listitem");
    const results = history.locator(".history-results");
    const search = history.getByRole("combobox", { name: "Search conversations" });
    await expect(history).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(rows).toHaveCount(8);
    await expect(page.locator("form.composer")).toHaveCount(0);
    await settle(page);

    // Each row reads "{context} · {n} messages"; the day groups carry the dates.
    await expect(rows.nth(0)).toContainText("harbor-notes · 4 messages");
    await expect(rows.nth(0).locator(".history-badge")).toHaveText("Active");
    await expect(rows.nth(3).locator(".history-badge")).toHaveText("Interrupted");
    await expect(history.locator(".badge-unread")).toHaveCount(2);

    // The search field has the keyboard; the chips are All, each project, then General.
    await expect(search).toBeFocused();
    await expect(history.locator(".filter-chip")).toHaveText(["All", "depth-survey", "ferry-timetable-generator-and-print-layouts", "harbor-notes", "General"]);
    await expect(history.locator(".history-day h3")).toHaveText(["Today", "Yesterday", "Earlier"]);
    const controls = [
      { name: "search", locator: search },
      { name: "Back", locator: history.getByRole("button", { name: "Back", exact: true }) },
      { name: "New conversation", locator: history.getByRole("button", { name: /^New conversation/ }) },
    ];
    for (const control of controls) await expectFullyVisible(control.locator, control.name);
    await expectNoOverlap(controls);

    // The chips stay one row, inside History (they scroll sideways when there are many).
    await expectInside(history.locator(".history-chips"), history, "chips");
    const chipTops = await history.locator(".filter-chip").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
    expect(new Set(chipTops).size, "every chip sits on the same row").toBe(1);

    // The list scrolls vertically under the search field; no row or control sticks out sideways.
    await expectScrollsVertically(results, "History");
    await expectInside(history, page.locator(".panel-card"), "History");
    await expectNoHorizontalOverflow(page, [".panel-card", ".panel-scroll", "#history", ".history-results", ".history-list", ".history-item", ".history-meta", ".history-actions"]);
    await expectWithinWidth(rows, history, "History rows");
    await expectWithinWidth(history.locator(".history-meta > *"), history, "row badges");
    await expectWithinWidth(history.locator(".history-actions button"), history, "row actions");

    // A long title is cut with an ellipsis, on purpose, on one line inside its row.
    const longTitle = rows.nth(1).locator(".history-title");
    const title = await longTitle.evaluate((node) => ({
      ellipsis: (node.textContent ?? "").endsWith("…") || node.scrollWidth > node.clientWidth,
      overflow: getComputedStyle(node).textOverflow,
      lines: Math.round(node.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(node).lineHeight)),
    }));
    expect(title).toEqual({ ellipsis: true, overflow: "ellipsis", lines: 1 });
    await expectInside(longTitle, rows.nth(1), "long title");

    // A row's own actions: an unread row has three, side by side.
    const second = rows.nth(1);
    await second.getByRole("button", { name: "Remove" }).scrollIntoViewIfNeeded();
    await settle(page);
    const actions = [
      { name: "Mark as read", locator: second.getByRole("button", { name: /^Mark .* as read$/ }) },
      { name: "Rename", locator: second.getByRole("button", { name: "Rename" }) },
      { name: "Remove", locator: second.getByRole("button", { name: "Remove" }) },
    ];
    for (const action of actions) {
      await expectFullyVisible(action.locator, action.name);
      await expectInside(action.locator, second, action.name);
    }
    await expectNoOverlap(actions);
    // The conversation that is open cannot be removed.
    await expect(rows.nth(0).getByRole("button", { name: "Remove" })).toBeDisabled();

    await expect(page).toHaveScreenshot("panel-history-day.png");

    // Asking to remove a row shows the confirmation in place. It is not confirmed.
    const third = rows.nth(2);
    await third.getByRole("button", { name: "Remove" }).click();
    await restPointer(page);
    const confirm = third.getByRole("group", { name: "Confirm removal" });
    const remove = confirm.getByRole("button", { name: "Remove" });
    const keep = confirm.getByRole("button", { name: "Keep" });
    await expect(confirm).toBeVisible();
    await settle(page);
    for (const [name, control] of [["Remove", remove], ["Keep", keep]] as const) {
      await expectFullyVisible(control, name);
      await expectInside(control, third, name);
    }
    await expectNoOverlap([{ name: "Remove", locator: remove }, { name: "Keep", locator: keep }]);
    await expectNoHorizontalOverflow(page, ["#history", ".history-item", ".history-confirm"]);
    await expect(page).toHaveScreenshot("panel-history-remove-confirm-day.png");

    // The end of the list, with the note about where conversations are stored.
    await keep.click();
    await restPointer(page);
    await expect(confirm).toHaveCount(0);
    await results.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await settle(page);
    await expectFullyVisible(history.locator(".fine-print"), "storage note");
    await expectFullyVisible(rows.nth(7).getByRole("button", { name: "Rename" }), "last row's Rename");
    await expect(page).toHaveScreenshot("panel-history-end-day.png");

    // Nothing was opened, renamed, removed or marked read.
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("Settings, night", () => {
  test.use({ theme: "dark" });

  test("diagnostics wrap long values and scroll inside the card", async ({ visual }) => {
    const fixture = settingsDiagnostics();
    const page = await visual.openPanel(fixture);
    const toggle = page.getByRole("button", { name: "Settings and diagnostics" });
    await toggle.click();
    await restPointer(page);

    const settings = page.getByRole("region", { name: "Settings and diagnostics" });
    const scroller = page.locator(".panel-settings-scroll");
    await expect(settings).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("form.composer")).toHaveCount(0);
    await settle(page);

    await expect(settings.getByRole("checkbox", { name: "Show temporary reply previews" })).toBeChecked();
    await expect(settings.getByRole("radio", { name: "System" })).toBeChecked();
    await expect(settings.getByRole("combobox")).toBeEnabled();
    await expect(settings.getByRole("region", { name: "Keyboard shortcuts" }).locator(".shortcut-row")).toHaveCount(3);
    const diagnostics = settings.getByRole("region", { name: "Cursor diagnostics" });
    await expect(diagnostics).toContainText(fixture.cli.detail);
    await expect(diagnostics).toContainText(fixture.projectDirectory!);
    await expect(diagnostics).toContainText("Open");
    await expect(settings.getByRole("region", { name: "Tool activity" }).locator(".notices li")).toHaveCount(2);
    await expect(settings.getByRole("region", { name: "Tool activity" }).locator(".tools li")).toHaveCount(4);

    for (const [name, control] of [
      ["heading", settings.getByRole("heading", { name: "Settings & diagnostics" })],
      ["Back to chat", settings.getByRole("button", { name: "Back to chat" })],
    ] as const) {
      await expectFullyVisible(control, name);
    }
    await expectNoOverlap([
      { name: "heading", locator: settings.getByRole("heading", { name: "Settings & diagnostics" }) },
      { name: "Back to chat", locator: settings.getByRole("button", { name: "Back to chat" }) },
    ]);

    // Long paths, commands and explanations wrap; the screen scrolls vertically only.
    await expectScrollsVertically(scroller, "Settings");
    await expectInside(scroller, page.locator(".panel-card"), "Settings");
    await expectNoHorizontalOverflow(page, [".panel-card", ".panel-settings-scroll", "#panel-settings", ".settings-group", ".choice-row", ".preview-duration", ".shortcut-row", ".facts", ".facts dd", ".notices li", ".tools li"]);
    await expectWithinWidth(settings.locator(".settings-group, .facts dd, .notices li, .tools li"), scroller, "diagnostics");

    await expect(page).toHaveScreenshot("panel-settings-night.png");

    // Check Cursor is reachable and whole. It is not pressed: the suite never asks about Cursor.
    const check = settings.getByRole("button", { name: "Check Cursor" });
    await check.scrollIntoViewIfNeeded();
    await settle(page);
    await expect(check).toBeEnabled();
    await expectFullyVisible(check, "Check Cursor");

    await scroller.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await settle(page);
    await expectFullyVisible(settings.getByRole("heading", { name: "Permissions & security" }), "safety heading");
    await expect(page).toHaveScreenshot("panel-settings-end-night.png");

    expect(await visual.actions()).toEqual([]);
  });
});
