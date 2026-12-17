import { expect, test } from "./fixtures";

test("board can compare contribution years on desktop and mobile", async ({ appPage: page }) => {
  const panel = page.getByRole("region", { name: "Mitgliedsbeiträge" });
  const year = panel.getByLabel("Beitragsjahr");
  await expect(year).toBeVisible({ timeout: 15000 });
  const current = Number(await year.inputValue());
  await panel.getByRole("button").last().click();
  await expect(year).toHaveValue(String(current + 1));
  await panel.getByText("Berechnung und Datenstand").click();
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(panel.getByText(/Es gelten die heutigen/)).toBeVisible();
    expect(
      await panel.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth,
      ),
    ).toBe(true);
  }
  await year.selectOption(String(current - 1));
  await expect(panel.getByText("Noch abrechenbar", { exact: false })).toHaveCount(0);
});
