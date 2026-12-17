import { IpcChannel } from "../../../src/desktop/ipc-channels.mjs";
import { conversationId, populatedHistory } from "../fixtures/snapshots";
import { expect, test } from "../support/app";

/*
 * The History palette's behaviour (docs/interface.md 6.7): search, chips and the keyboard. No
 * screenshots: the layout is covered by panel-history-settings. The harness records what the
 * panel asks main for, so each test checks what opening a row sends.
 */

const DEPTH_SURVEY = "depth-survey";
const DEPTH_TITLE = "Compare two ways to store sounding depths";
/** The row shows the first 44 characters of "Rename the mooring fields without breaking the import". */
const MOORING_TITLE = "Rename the mooring fields without breaking";

test.describe("History palette", () => {
  test("typing narrows the list, a chip keeps one project, and neither opens anything", async ({ visual }) => {
    const page = await visual.openPanel(populatedHistory());
    await page.getByRole("button", { name: "History", exact: true }).click();
    const history = page.getByRole("region", { name: "Conversation history" });
    const search = history.getByRole("combobox", { name: "Search conversations" });
    const rows = history.locator(".history-day").getByRole("listitem");
    await expect(rows).toHaveCount(8);

    await search.fill("MOORING fields");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(MOORING_TITLE);

    await search.fill("no conversation has this");
    await expect(rows).toHaveCount(0);
    await expect(history.getByText("No conversations match.")).toBeVisible();
    // New conversation stays, whatever the search.
    await expect(history.getByRole("button", { name: /^New conversation/ })).toBeVisible();

    await search.fill("");
    const chip = history.getByRole("button", { name: DEPTH_SURVEY, exact: true });
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    // The keyboard goes back to the search field, where the arrows and Enter work.
    await expect(search).toBeFocused();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(DEPTH_TITLE);
    await history.getByRole("button", { name: "All", exact: true }).click();
    await expect(rows).toHaveCount(8);

    expect(await visual.actions()).toEqual([]);
  });

  test("Up and Down move the highlight from the search field, and Enter opens it", async ({ visual }) => {
    const page = await visual.openPanel(populatedHistory());
    await page.keyboard.press("Control+K");
    const history = page.getByRole("region", { name: "Conversation history" });
    const search = history.getByRole("combobox", { name: "Search conversations" });
    await expect(search).toBeFocused();
    const highlighted = history.locator(".history-highlight");
    await expect(highlighted).toContainText("New conversation");

    await page.keyboard.press("ArrowUp");
    await expect(highlighted).toContainText("New conversation");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(highlighted).toHaveCount(1);
    const id = await highlighted.locator("button.history-open").getAttribute("id");
    await expect(search).toHaveAttribute("aria-activedescendant", id ?? "");
    await expect(search).toBeFocused();

    // A search resets the highlight to its first row; Enter opens the one search found.
    await search.fill(DEPTH_TITLE);
    await page.keyboard.press("ArrowDown");
    await expect(highlighted).toContainText(DEPTH_TITLE);
    await page.keyboard.press("Enter");
    await expect.poll(() => visual.actions()).toEqual([{ channel: IpcChannel.SELECT_CONVERSATION, payload: { id: conversationId(6) } }]);
  });

  test("Enter on New conversation starts a draft, and Escape closes History", async ({ visual }) => {
    const page = await visual.openPanel(populatedHistory());
    const toggle = page.getByRole("button", { name: "History", exact: true });
    await toggle.click();
    await page.keyboard.press("Enter");
    await expect.poll(() => visual.actions()).toEqual([{ channel: IpcChannel.NEW_CONVERSATION, payload: null }]);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});
