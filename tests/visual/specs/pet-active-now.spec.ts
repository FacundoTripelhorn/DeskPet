import { activeA, activeB, backgroundRequestClosedPet, withQuickBubble } from "../fixtures/concurrent";
import { LiveStatus } from "../fixtures/live-rows";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectInside, expectNoHorizontalOverflow } from "../support/layout";

/*
 * The pet window with two live conversations. The harness
 * plays main's part by publishing the snapshot main would publish after the panel focused
 * another conversation. Each screenshot is taken after its layout has been measured.
 */

test.describe("Quick Bubble with two conversations", () => {
  test("each conversation keeps its own unsent text when the panel switches A → B → A", async ({ visual }) => {
    const page = await visual.openPet(withQuickBubble(activeA()));
    const box = page.getByRole("textbox", { name: "Message Dinosaurio" });
    await box.fill("Unsent question for the tide cache");

    // The panel focused B: the bubble now talks to B, and A's text is not offered to B.
    await visual.setSnapshot(withQuickBubble(activeB()));
    await expect(page.locator(".qb-chip")).toContainText("ferry-timetable");
    await expect(box).toHaveValue("");
    await box.fill("Unsent question for the ferry notes");

    // Back to A: A's text returns; B's is kept for B.
    await visual.setSnapshot(withQuickBubble(activeA()));
    await expect(page.locator(".qb-chip")).toContainText("harbor-notes");
    await expect(box).toHaveValue("Unsent question for the tide cache");
    await visual.setSnapshot(withQuickBubble(activeB()));
    await expect(box).toHaveValue("Unsent question for the ferry notes");

    // Nothing was sent anywhere.
    expect(await visual.actions()).toEqual([]);
  });

  test("a request in another conversation shows a generic banner whose Review opens it", async ({ visual }) => {
    const page = await visual.openPet(withQuickBubble({ ...activeA({ bStatus: LiveStatus.NEEDS_YOU }), needsYou: { count: 1, desktop: false } }));
    const bubble = page.getByRole("dialog", { name: "Quick chat with Dinosaurio" });
    const banner = bubble.locator(".qb-needs-elsewhere");
    await expect(banner).toHaveText(/Needs you · in another conversation/);
    // B's command is private to B: no command text, no code element.
    await expect(banner.locator("code")).toHaveCount(0);
    await expect(bubble).not.toContainText("Run ");
    await settle(page);
    const review = banner.getByRole("button", { name: "Review the waiting request" });
    await expectFullyVisible(review, "Review");
    await expectInside(banner, bubble, "banner");
    await expectNoHorizontalOverflow(page, [".quick-bubble", ".qb-needs-elsewhere"]);
    await expect(page).toHaveScreenshot("quick-bubble-needs-elsewhere-day.png");
    await review.click();
    expect((await visual.actions()).map((call) => call.channel)).toEqual(["deskpet:review-request"]);
  });
});

test.describe("Closed pet with a request in another conversation", () => {
  test("the desktop bubble says Needs you without a command and opens the request", async ({ visual }) => {
    const page = await visual.openPet(backgroundRequestClosedPet());
    const needs = page.locator(".speech-needs");
    await expect(needs).toBeVisible();
    await expect(needs).toContainText("Needs you · in another conversation");
    await expect(needs).toContainText("Open to answer ›");
    await expect(needs.locator("code")).toHaveCount(0);
    await expect(needs).not.toContainText("Run");
    // The "!" badge marks Dinosaurio, as for a request in the focused conversation.
    await expect(page.locator(".pet-badge.pet-badge-needs")).toHaveText("!");
    await settle(page);
    await expectFullyVisible(needs, "Needs you bubble");
    await expect(page).toHaveScreenshot("pet-needs-elsewhere-day.png");
    await needs.click();
    expect((await visual.actions()).map((call) => call.channel)).toEqual(["deskpet:review-request"]);
  });
});
